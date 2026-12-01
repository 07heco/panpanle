function tradePerformance(state, now = Date.now()) {
  const capital = state?.capital || 1000000;
  const frozen = (state?.pending || []).reduce((sum, order) => sum + (order.side === 'B' ? Number(order.frozen) || 0 : 0), 0);
  const marketValue = Object.values(state?.positions || {}).reduce((sum, position) =>
    sum + (position.mktValue ?? (position.price || 0) * position.shares), 0);
  const total = (state?.cash ?? capital) + frozen + marketValue;
  const clock = new Date(now + 28800000);
  const today = clock.toISOString().slice(0, 10);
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
  return { total, marketValue, frozen, day: pct(baseline(today)), week: pct(baseline(monday)), all: pct(capital) };
}

module.exports = { tradePerformance };
