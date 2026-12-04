const beijingDay = timestamp => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(timestamp));

function replayAt(state, timestamp) {
  let cash = Number(state?.cash) || 0;
  const shares = Object.fromEntries(Object.entries(state?.positions || {})
    .map(([secid, position]) => [secid, Number(position?.shares) || 0]));
  for (const trade of state?.trades || []) {
    const at = Number(trade?.t);
    if (!Number.isFinite(at) || at <= timestamp) continue;
    const amount = (Number(trade.price) || 0) * (Number(trade.shares) || 0);
    const fee = Number(trade.fee) || 0;
    if (trade.side === 'B') {
      cash += amount + fee;
      shares[trade.secid] = (shares[trade.secid] || 0) - (Number(trade.shares) || 0);
    } else if (trade.side === 'S') {
      cash -= amount - fee;
      shares[trade.secid] = (shares[trade.secid] || 0) + (Number(trade.shares) || 0);
    }
  }
  for (const secid of Object.keys(shares)) if (!(shares[secid] > 0)) delete shares[secid];
  return { cash, shares };
}

function calculatePoint(state, prices, timestamp) {
  const at = replayAt(state, timestamp);
  const frozenCash = (state?.pending || []).reduce((total, order) => total + (order?.side === 'B' ? Number(order.frozen) || 0 : 0), 0);
  let marketValue = 0;
  const missing = [];
  for (const [secid, shares] of Object.entries(at.shares)) {
    const price = Number(prices?.[secid]);
    if (!(price > 0) || !Number.isFinite(price)) { missing.push(secid); continue; }
    marketValue += shares * price;
  }
  if (missing.length) return { t: timestamp, partial: true, missing };
  const value = at.cash + frozenCash + marketValue;
  return { t: timestamp, v: Math.round(value * 100) / 100, r: value > 0 ? marketValue / value : 0, partial: false };
}

function calculateSeries(state, quotes, options = {}) {
  const day = options.day;
  const timestamps = new Set();
  for (const points of Object.values(quotes || {})) {
    for (const point of points || []) {
      const timestamp = Number(point?.t);
      if (Number.isFinite(timestamp) && (!day || beijingDay(timestamp) === day)) timestamps.add(timestamp);
    }
  }
  return [...timestamps].sort((a, b) => a - b).map(timestamp => {
    const prices = {};
    for (const [secid, points] of Object.entries(quotes || {})) {
      const match = (points || []).find(point => Number(point.t) === timestamp);
      if (match) prices[secid] = match.price;
    }
    return calculatePoint(state, prices, timestamp);
  });
}

function matchBenchmark(points, benchmark) {
  const byTime = new Map((benchmark || []).map(point => [Number(point.t), Number(point.v)]));
  return (points || []).map(point => ({ ...point, benchmark: byTime.get(Number(point.t)) ?? null }));
}

module.exports = { replayAt, calculatePoint, calculateSeries, matchBenchmark, beijingDay };
