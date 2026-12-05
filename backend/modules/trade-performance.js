function beijingDate(timestamp) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(timestamp));
}

function isSettledPoint(point) {
  return point && typeof point.d === 'string' && Number.isFinite(Number(point.v))
    && (point.settled === true || (!point.est && !point.calc));
}

function tradePerformance(state, now = Date.now(), options = {}) {
  const capital = state?.capital || 1000000;
  const clock = new Date(now + 28800000);
  const today = clock.toISOString().slice(0, 10);
  const pending = state?.pending || [];
  let expiredFrozen = 0;
  const activePending = pending.filter(order => {
    if (!Number.isFinite(Number(order?.t))) return true;
    const active = beijingDate(Number(order.t)) >= today;
    if (!active && order.side === 'B') expiredFrozen += Number(order.frozen) || 0;
    return active;
  });
  const frozen = activePending.reduce((sum, order) => sum + (order.side === 'B' ? Number(order.frozen) || 0 : 0), 0);
  const marketValue = Object.values(state?.positions || {}).reduce((sum, position) =>
    sum + (position.mktValue ?? (position.price || 0) * position.shares), 0);
  const total = (state?.cash ?? capital) + expiredFrozen + frozen + marketValue;
  clock.setUTCDate(clock.getUTCDate() - (clock.getUTCDay() + 6) % 7);
  const monday = clock.toISOString().slice(0, 10);
  const baseline = boundary => {
    let previous;
    for (const point of state?.equity || []) {
      if (point.d < boundary && (!previous || point.d >= previous.d)) previous = point;
    }
    return previous?.v ?? capital;
  };
  const pct = base => base > 0 ? Math.round((total - base) / base * 10000) / 100 : null;
  const settled = [...(state?.equity || [])].filter(point => isSettledPoint(point) && point.d < today)
    .sort((a, b) => String(a.d).localeCompare(String(b.d)));
  const latestSettled = settled.at(-1);
  const previousSettled = settled.at(-2);
  const settledDayBase = previousSettled?.v ?? capital;
  const settledDay = latestSettled ? Math.round((latestSettled.v - settledDayBase) / settledDayBase * 10000) / 100 : pct(capital);
  const day = options.dayMode === 'settled' ? settledDay : pct(baseline(today));
  return { total, marketValue, frozen, day, week: pct(baseline(monday)), all: pct(capital) };
}

module.exports = { tradePerformance, isSettledPoint };
