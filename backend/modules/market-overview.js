const fs = require('node:fs');
const path = require('node:path');
const { beijingParts, marketSessionAt } = require('./market-overview-light');

const bands = [
  ['>10%', 10], ['7%～10%', 7], ['5%～7%', 5], ['3%～5%', 3], ['0%～3%', 0],
  ['平盘', null], ['-3%～0%', -3], ['-5%～-3%', -5], ['-7%～-5%', -7], ['-10%～-7%', -10],
  ['<-10%', -Infinity],
];

function marketBreadth(rows) {
  const buckets = bands.map(([label], index) => ({ label, count: 0, direction: Math.sign(5 - index) }));
  let total = 0;
  let sum = 0;
  const values = rows && typeof rows[Symbol.iterator] === 'function' ? rows : Object.values(rows || {});
  for (const row of values) {
    const raw = row.pct ?? row.f3;
    const price = Number(row.price ?? row.f2);
    if (raw === '' || raw == null || !Number.isFinite(price) || price <= 0) continue;
    const change = Number(raw);
    if (!Number.isFinite(change)) continue;
    const index = change === 0 ? 5 : bands.findIndex(([, edge]) => edge !== null && (
      change > 0 ? change > edge : edge < 0 && change >= edge
    ));
    buckets[index].count++;
    total++;
    sum += change;
  }
  return {
    total, avg: total ? sum / total : null, buckets,
    up: buckets.slice(0, 5).reduce((sum, bucket) => sum + bucket.count, 0),
    flat: buckets[5].count,
    down: buckets.slice(6).reduce((sum, bucket) => sum + bucket.count, 0),
  };
}

const quoteMaxAge = 15 * 60000;
const SNAPSHOT_VERSION = 1;

function quoteIsStale(dataTs, now = Date.now()) {
  return !dataTs || now - dataTs > quoteMaxAge;
}

function validSnapshot(value) {
  return value && value.version === SNAPSHOT_VERSION
    && /^\d{4}-\d{2}-\d{2}$/.test(value.tradingDate)
    && ['morning', 'afternoon'].includes(value.session)
    && Number.isFinite(value.capturedAt)
    && (value.dataTs == null || Number.isFinite(value.dataTs))
    && value.stats && Array.isArray(value.stats.buckets)
    && Number.isFinite(value.stats.total);
}

function createClosedSnapshotStore(file) {
  let cached;

  function load() {
    if (!file) return cached;
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      cached = validSnapshot(value) ? value : undefined;
    } catch {
      cached = undefined;
    }
    return cached;
  }

  function save(value) {
    if (!file || !validSnapshot(value)) return;
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(value));
      fs.renameSync(temp, file);
      cached = value;
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch {}
    }
  }

  return { load, save };
}

function responseFor(source, stats, now, extra = {}) {
  return { code: 0, ...stats, source: source.name, stale: quoteIsStale(source.dataTs, now),
    ts: source.ts, dataTs: source.dataTs, listed: source.listed, complete: source.complete === true, ...extra };
}

function mountMarketOverview(app, getSnapshot, getSkeleton, getLight, options = {}) {
  const now = options.now || (() => Date.now());
  const snapshotStore = createClosedSnapshotStore(options.snapshotFile);
  let savedKey = '';

  const saveLive = (source, stats, session, at) => {
    if (!source.dataTs) return;
    const parts = beijingParts(new Date(source.dataTs));
    const current = beijingParts(at);
    if (parts.date !== current.date) return;
    const value = {
      version: SNAPSHOT_VERSION,
      tradingDate: current.date,
      session,
      capturedAt: source.ts || now(),
      dataTs: source.dataTs,
      source: source.name,
      listed: source.listed,
      complete: source.complete === true,
      stats,
    };
    const key = `${value.tradingDate}:${value.session}:${value.dataTs}`;
    if (key !== savedKey) {
      savedKey = key;
      snapshotStore.save(value);
    }
  };

  app.get('/api/market/overview', async (_req, res) => {
    const capturedAt = now();
    const at = new Date(capturedAt);
    const session = marketSessionAt(at);
    const closed = session === 'closed';
    const stored = snapshotStore.load();
    if (closed && stored) {
      return res.json(responseFor({ ...stored, name: 'snapshot' }, stored.stats, capturedAt, { snapshot: true }));
    }

    const light = closed ? null : (getLight ? await getLight().catch(() => null) : null);
    const snapshot = getSnapshot();
    const skeleton = getSkeleton();
    const currentDate = beijingParts(at).date;
    const best = [light, snapshot, skeleton].filter(Boolean).map(source => ({ ...source,
      stale: quoteIsStale(source.dataTs, capturedAt) || !source.dataTs || beijingParts(new Date(source.dataTs)).date !== currentDate,
      stats: marketBreadth(source.rows),
    }))
      .filter(source => source.stats.total).sort((a, b) => Number(a.stale) - Number(b.stale) || b.stats.total - a.stats.total);
    const source = best.find(item => !item.stale);
    if (source?.stats.total) {
      if (!closed && !source.stale) saveLive(source, source.stats, session, at);
      return res.json(responseFor(source, source.stats, capturedAt));
    }
    if (stored) return res.json(responseFor({ ...stored, name: 'snapshot' }, stored.stats, capturedAt, { snapshot: true }));
    if (best[0]?.stats.total) return res.json(responseFor(best[0], best[0].stats, capturedAt));
    return res.json({ code: 1, msg: '行情样本正在准备，请稍后刷新。' });
  });
}

module.exports = { mountMarketOverview, marketBreadth, quoteIsStale, createClosedSnapshotStore, validSnapshot };
