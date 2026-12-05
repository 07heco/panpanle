const { test, expect } = require('./fixtures');
const quotedAt = Math.floor(Date.now() / 1000);

test.use({ quoteSnapshot: {
  ts: Date.now(), total: 1, rows: { '1.608021': { price: 10, pct: 0 } },
}, quoteListing: { rows: Array.from({ length: 250 }, (_, index) => ({
  f12: String(608000 + index), f13: 1, f14: '预热样本 ' + index,
  f2: index < 21 ? 0 : 12, f3: 1, f124: quotedAt,
})) }, quoteEnrichment: {
  '1.608021': { price: 12, pct: 1 },
  '1.608249': { price: 12, pct: 1 },
} });

test('the overview does not replace a full-market snapshot with the first listing page', async ({ request, appUrl }) => {
  const response = await request.get(appUrl + '/api/market/overview');
  expect(await response.json()).toMatchObject({
    code: 0, total: 1, listed: 1, source: 'snapshot', complete: false, stale: true,
  });
});

test('snapshot prewarming keeps every listed security even when its quote is zero', async ({ request, appUrl }) => {
  const get = async path => (await request.get(appUrl + path)).json();
  const first = await get('/api/list?fid=f12&po=0&pn=1&pz=300');
  expect(first).toMatchObject({ code: 0, total: 250, pagination: { source: 'eastmoney', nextPage: 2, complete: false } });
  expect(first.list).toHaveLength(100);
  const previous = await get('/api/qb-snapshot');
  expect(await get('/api/qb-snapshot?build=1')).toMatchObject({ building: true });
  await expect.poll(async () => (await get('/api/qb-snapshot')).ts, { timeout: 10000 })
    .toBeGreaterThan(previous.ts);
  await expect.poll(() => get('/api/qb-snapshot'), { timeout: 10000 }).toMatchObject({
    code: 0, complete: true, universeComplete: true, total: 250, listed: 250,
    membershipCoverage: 'provider-complete',
    rows: { '1.608021': { price: 12 }, '1.608249': { price: 12 } },
  });
});
