function beijingDate(timestamp) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp));
}

function intradayDailyPoints(value) {
  const latest = new Map();
  for (const point of value?.intraday || []) {
    const t = Number(point?.t);
    const v = Number(point?.v);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    latest.set(beijingDate(t), { d: beijingDate(t), v, r: Number.isFinite(Number(point.r)) ? Number(point.r) : undefined, est: true });
  }
  return latest;
}

function rebuildState(value, options = {}) {
  if (!value || !Array.isArray(value.equity) || !Array.isArray(value.intraday)) return { changed: false, added: 0, value };
  const daily = intradayDailyPoints(value);
  const existing = new Set(value.equity.filter(point => point && typeof point.d === 'string').map(point => point.d));
  const today = options.today || beijingDate(Date.now());
  const allowToday = options.allowToday === true;
  const added = [...daily.entries()].filter(([day]) => !existing.has(day)
    && (!options.before || day <= options.before)
    && (allowToday || day < today)).map(([, point]) => point);
  if (!added.length) return { changed: false, added: 0, value };
  value.equity = [...value.equity, ...added].sort((a, b) => String(a.d).localeCompare(String(b.d)));
  return { changed: true, added: added.length, value };
}

function stateAtClose(value, day) {
  let cash = Number(value?.cash) || 0;
  const shares = {};
  for (const [secid, position] of Object.entries(value?.positions || {})) {
    shares[secid] = Number(position?.shares) || 0;
  }
  for (const trade of value?.trades || []) {
    const tradeDay = Number.isFinite(Number(trade?.t)) ? beijingDate(Number(trade.t)) : '';
    if (!tradeDay || tradeDay <= day) continue;
    const amount = (Number(trade.price) || 0) * (Number(trade.shares) || 0);
    const fee = Number(trade.fee) || 0;
    if (trade.side === 'B') { cash += amount + fee; shares[trade.secid] = (shares[trade.secid] || 0) - trade.shares; }
    if (trade.side === 'S') { cash -= amount - fee; shares[trade.secid] = (shares[trade.secid] || 0) + trade.shares; }
  }
  for (const secid of Object.keys(shares)) if (!(shares[secid] > 0)) delete shares[secid];
  return { cash, shares };
}

function pickClose(closes, day) {
  if (!closes) return 0;
  if (closes[day] > 0) return closes[day];
  const previous = Object.keys(closes).filter(key => key < day).sort().at(-1);
  if (!previous) return 0;
  const gap = (Date.parse(day) - Date.parse(previous)) / 86400000;
  return gap <= 15 ? closes[previous] : 0;
}

function rebuildDay(day, at, closes) {
  let marketValue = 0;
  for (const [secid, shares] of Object.entries(at.shares)) {
    const close = pickClose(closes[secid], day);
    if (!(close > 0)) return null;
    marketValue += shares * close;
  }
  const total = at.cash + marketValue;
  return total > 0 ? { v: Math.round(total * 100) / 100, r: total ? marketValue / total : 0 } : null;
}

function expirePending(value, today, throughToday = false) {
  const pending = Array.isArray(value?.pending) ? value.pending : [];
  const expired = pending.filter(order => {
    const t = Number(order?.t);
    if (!Number.isFinite(t)) return false;
    const day = beijingDate(t);
    return day < today || (throughToday && day === today);
  });
  if (!expired.length) return 0;
  value.pending = pending.filter(order => !expired.includes(order));
  if (!Array.isArray(value.orders)) value.orders = [];
  for (const order of expired.slice().reverse()) {
    if (order.side === 'B') value.cash = (Number(value.cash) || 0) + (Number(order.frozen) || 0);
    if (order.side === 'S') {
      const position = value.positions?.[order.secid];
      if (position) position.frozen = Math.max((position.frozen || 0) - (Number(order.shares) || 0), 0);
    }
    value.orders.unshift({ t: order.t, orderId: order.id, side: order.side, secid: order.secid,
      name: order.name, price: order.price, shares: order.shares, fee: 0, status: '未成交' });
  }
  return expired.length;
}

async function rebuildSettledState(value, options = {}) {
  const today = options.today || beijingDate(Date.now());
  const expired = expirePending(value, today, options.expireThroughToday === true);
  if (typeof options.resolveClose !== 'function' || !Array.isArray(value?.equity)) {
    return { changed: expired > 0, expired, settledDays: [], value };
  }
  const points = value.equity;
  const targets = points.filter(point => point && typeof point.d === 'string'
    && (!options.before || point.d <= options.before)
    && ((point.d < today && (point.est || point.calc))
      || (options.allowToday === true && point.d === today && point.settled !== true)));
  const secids = new Set(Object.keys(value.positions || {}));
  for (const trade of value.trades || []) if (trade?.secid) secids.add(trade.secid);
  const closeCache = new Map();
  const closeMap = async secid => {
    if (!closeCache.has(secid)) closeCache.set(secid, Promise.resolve().then(() => options.resolveClose(secid)).catch(() => null));
    return closeCache.get(secid);
  };
  const closes = {};
  for (const secid of secids) closes[secid] = await closeMap(secid);
  let changed = expired > 0;
  const settledDays = [];
  for (const point of targets) {
    const result = rebuildDay(point.d, stateAtClose(value, point.d), closes);
    if (!result) continue;
    point.v = result.v;
    point.r = result.r;
    point.settled = true;
    delete point.est;
    changed = true;
    settledDays.push(point.d);
  }
  const hasToday = points.some(point => point?.d === today);
  if (options.allowToday === true && !hasToday && options.resolveClose) {
    const indexCloses = await closeMap('1.000001');
    if (indexCloses?.[today]) {
      const result = rebuildDay(today, stateAtClose(value, today), closes);
      if (result) {
        points.push({ d: today, v: result.v, r: result.r, settled: true });
        changed = true;
        settledDays.push(today);
      }
    }
  }
  if (changed) points.sort((a, b) => String(a.d).localeCompare(String(b.d)));
  return { changed, expired, settledDays, value };
}

function rebuildAll(directory, options = {}) {
  if (typeof options.resolveClose === 'function') return rebuildAllSettled(directory, options);
  const fs = require('node:fs');
  const path = require('node:path');
  const files = fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/i.test(name)) : [];
  const results = [];
  for (const name of files) {
    const file = path.join(directory, name);
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { results.push({ file: name, error: 'parse' }); continue; }
    const result = rebuildState(envelope.value, options);
    if (!result.changed) continue;
    if (options.write === true) {
      fs.copyFileSync(file, `${file}.bak-equity-${Date.now()}`);
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(envelope), { mode: 0o600 });
      fs.renameSync(temp, file);
    }
    results.push({ file: name, added: result.added });
  }
  if (options.write === true && options.keepBackups) {
    const backups = fs.readdirSync(directory).filter(name => name.includes('.bak-equity-')).sort();
    while (backups.length > options.keepBackups) fs.unlinkSync(path.join(directory, backups.shift()));
  }
  return results;
}

async function rebuildAllSettled(directory, options = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  const files = fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/i.test(name)) : [];
  const results = [];
  for (const name of files) {
    const file = path.join(directory, name);
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { results.push({ file: name, error: 'parse' }); continue; }
    const result = await rebuildSettledState(envelope.value, options);
    if (!result.changed) continue;
    if (options.write === true) {
      fs.copyFileSync(file, `${file}.bak-equity-${Date.now()}`);
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(envelope), { mode: 0o600 });
      fs.renameSync(temp, file);
    }
    results.push({ file: name, added: result.settledDays.length, expired: result.expired });
  }
  if (options.write === true && options.keepBackups) {
    const backups = fs.readdirSync(directory).filter(name => name.includes('.bak-equity-')).sort();
    while (backups.length > options.keepBackups) fs.unlinkSync(path.join(directory, backups.shift()));
  }
  return results;
}

module.exports = { beijingDate, intradayDailyPoints, rebuildState, rebuildSettledState, rebuildAll };
