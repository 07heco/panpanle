const MIN_ROWS = 3000;
const BATCH_SIZE = 800;
const CONCURRENCY = 3;
const ACTIVE_TTL = 10 * 1000;
const IDLE_TTL = 120 * 1000;

const BEIJING_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function beijingParts(date = new Date()) {
  const parts = Object.fromEntries(BEIJING_CLOCK.formatToParts(date).map(part => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    seconds: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second),
  };
}

function marketSessionAt(date = new Date()) {
  const { weekday, seconds } = beijingParts(date);
  if (weekday === 'Sat' || weekday === 'Sun') return 'closed';
  if (seconds >= 9 * 3600 + 30 * 60 && seconds < 11 * 3600 + 30 * 60) return 'morning';
  if (seconds >= 13 * 3600 && seconds < 15 * 3600) return 'afternoon';
  return 'closed';
}

function isTradingSession(date = new Date()) {
  return marketSessionAt(date) !== 'closed';
}

function uniqueSymbols(entries) {
  const result = [];
  const seen = new Set();
  for (const entry of entries || []) {
    const code = String(entry?.code || '');
    if (!/^\d{6}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    result.push({ code, secid: entry.secid || '', symbol: entry.symbol || code });
  }
  return result;
}

function createMarketLight({ getEntries, fetchBatch, now = () => Date.now(), session = isTradingSession, minRows = MIN_ROWS } = {}) {
  let cache = null;
  let pending = null;

  async function build() {
    const symbols = uniqueSymbols(await getEntries());
    if (symbols.length < minRows) throw new Error('全市场证券名单不足 ' + symbols.length);
    const batches = [];
    for (let i = 0; i < symbols.length; i += BATCH_SIZE) batches.push(symbols.slice(i, i + BATCH_SIZE));
    const rows = {};
    let dataTs = 0;
    let cursor = 0;
    const worker = async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor++];
        let result;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            result = await fetchBatch(batch);
            break;
          } catch (error) {
            if (attempt === 1) throw error;
            await new Promise(resolve => setTimeout(resolve, 300));
          }
        }
        for (const row of result?.rows || []) {
          const code = String(row?.code || '');
          const price = Number(row?.price);
          const pct = Number(row?.pct);
          if (!/^\d{6}$/.test(code) || !Number.isFinite(price) || price <= 0 || !Number.isFinite(pct)) continue;
          if (/退/.test(String(row.name || '')) || /^PT/i.test(String(row.name || ''))) continue;
          const secid = batch.find(item => item.code === code)?.secid;
          rows[secid || code] = { code, name: String(row.name || code), price, pct };
          const quoteTime = Number(row.quoteTime) || 0;
          if (quoteTime > dataTs) dataTs = quoteTime;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));
    const total = Object.keys(rows).length;
    if (total < minRows) throw new Error('轻量行情覆盖不足 ' + total);
    const ts = now();
    cache = {
      name: 'light', rows, total, listed: symbols.length,
      complete: total >= symbols.length, ts, dataTs: dataTs || null,
    };
    return cache;
  }

  async function get() {
    const ttl = session() ? ACTIVE_TTL : IDLE_TTL;
    if (cache && now() - cache.ts < ttl) return cache;
    if (!pending) pending = build().catch(error => {
      if (cache) return cache;
      throw error;
    }).finally(() => { pending = null; });
    return pending;
  }

  return { get, build, get cache() { return cache; } };
}

module.exports = {
  ACTIVE_TTL,
  IDLE_TTL,
  MIN_ROWS,
  BATCH_SIZE,
  CONCURRENCY,
  beijingParts,
  marketSessionAt,
  isTradingSession,
  uniqueSymbols,
  createMarketLight,
};
