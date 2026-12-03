const { test, expect } = require('./fixtures');
const quotedAt = Math.floor(Date.now() / 1000);

test.use({ quoteSnapshot: {
  ts: Date.now(), total: 1, rows: { '1.608021': { price: 10, pct: 0 } },
}, quoteListing: { rows: Array.from({ length: 250 }, (_, index) => ({
  f12: String(608000 + index), f13: 1, f14: '预热样本 ' + index,
  f2: index < 21 ? 0 : 12, f3: 1, f124: quotedAt,
})) } });

test('the overview advances the quote time from a recent cache without a quote time and identifies the reduced sample', async ({ request, appUrl }) => {
  const response = await request.get(appUrl + '/api/market/overview');
  expect(await response.json()).toMatchObject({
    code: 0, total: 79, listed: 250, source: 'sample', complete: false, dataTs: quotedAt * 1000, stale: false,
  });
});

test('snapshot prewarming publishes all eligible basic rows despite a short filtered first page', async ({ request, appUrl }) => {
  const get = async path => (await request.get(appUrl + path)).json();
  const first = await get('/api/list?fid=f12&po=0&pn=1&pz=300');
  expect(first).toMatchObject({ code: 0, total: 250, pagination: { source: 'eastmoney', nextPage: 2, complete: false } });
  expect(first.list).toHaveLength(79);
  expect(await get('/api/qb-snapshot?build=1')).toMatchObject({ building: true });
  await expect.poll(() => get('/api/qb-snapshot'), { timeout: 10000 }).toMatchObject({
    code: 0, complete: true, total: 229, listed: 250,
    rows: { '1.608021': { price: 12 }, '1.608249': { price: 12 } },
  });
});
