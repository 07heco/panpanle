const bands = [
  ['>10%', 10], ['7%～10%', 7], ['5%～7%', 5], ['3%～5%', 3], ['0%～3%', 0],
  ['平盘', null], ['-3%～0%', -3], ['-5%～-3%', -5], ['-7%～-5%', -7], ['-10%～-7%', -10],
  ['<-10%', -Infinity],
];

function marketBreadth(rows) {
  const buckets = bands.map(([label], index) => ({ label, count: 0, direction: Math.sign(5 - index) }));
  let total = 0;
  let sum = 0;
  for (const row of rows) {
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

function quoteIsStale(dataTs) {
  return !dataTs || Date.now() - dataTs > quoteMaxAge;
}

function mountMarketOverview(app, getSnapshot, getSkeleton, getBasicSample) {
  let pending;
  let lastSample;
  let sampledAt = 0;
  async function readBasicSample() {
    if (Date.now() - sampledAt < 60000) return lastSample;
    if (!pending) {
      pending = getBasicSample().catch(() => null).then(sample => {
        lastSample = sample || lastSample;
        sampledAt = Date.now();
        return lastSample;
      }).finally(() => { pending = null; });
    }
    return pending;
  }

  app.get('/api/market/overview', async (_req, res) => {
    const snapshot = getSnapshot();
    const skeleton = getSkeleton();
    const best = [snapshot, skeleton].filter(Boolean).map(source => ({ ...source, stale: quoteIsStale(source.dataTs), stats: marketBreadth(source.rows) }))
      .filter(source => source.stats.total).sort((a, b) => Number(a.stale) - Number(b.stale) || b.stats.total - a.stats.total);
    let source = best[0];
    if (!source || source.stale) {
      const sample = await readBasicSample();
      if (sample) {
        const stats = marketBreadth(sample.rows);
        const stale = quoteIsStale(sample.dataTs);
        const newer = !source || (source.dataTs ? sample.dataTs > source.dataTs : !stale);
        if (stats.total && newer) source = { ...sample, stale, stats };
      }
    }
    if (source?.stats.total) return res.json({ code: 0, ...source.stats, source: source.name, stale: source.stale,
      ts: source.ts, dataTs: source.dataTs, listed: source.listed, complete: source.complete === true });
    return res.json({ code: 1, msg: '行情样本正在准备，请稍后刷新。' });
  });
}

module.exports = { mountMarketOverview };
