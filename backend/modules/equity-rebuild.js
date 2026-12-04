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
  const added = [...daily.entries()].filter(([day]) => !existing.has(day) && (!options.before || day <= options.before)).map(([, point]) => point);
  if (!added.length) return { changed: false, added: 0, value };
  value.equity = [...value.equity, ...added].sort((a, b) => String(a.d).localeCompare(String(b.d)));
  return { changed: true, added: added.length, value };
}

module.exports = { beijingDate, intradayDailyPoints, rebuildState };
