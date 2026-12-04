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

function rebuildAll(directory, options = {}) {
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

module.exports = { beijingDate, intradayDailyPoints, rebuildState, rebuildAll };
