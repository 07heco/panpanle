const { test, expect } = require('./fixtures');

const capturedAt = '2026-12-05T01:00:00.000Z';
const cachedUniverse = {
  schemaVersion: 1,
  capturedAt,
  membershipCoverage: 'provider-complete',
  authority: { verified: false, source: null, checkedAt: null },
  sourceCounts: [
    { name: 'sina-sh', market: 'SH', reported: 2, received: 2, unique: 2, error: null },
    { name: 'sina-sz', market: 'SZ', reported: 2, received: 2, unique: 2, error: null },
    { name: 'xueqiu-bj', market: 'BJ', reported: 1, received: 1, unique: 1, error: null },
  ],
  total: 5,
  securities: [
    { market: 'SH', code: '600001', name: '沪市样本一', status: 'active', source: 'sina-sh' },
    { market: 'SH', code: '600002', name: '沪市样本二', status: 'active', source: 'sina-sh' },
    { market: 'SZ', code: '000001', name: '深市样本一', status: 'active', source: 'sina-sz' },
    { market: 'SZ', code: '000002', name: '深市样本二', status: 'active', source: 'sina-sz' },
    { market: 'BJ', code: '920001', name: '北交所样本', status: 'active', source: 'xueqiu-bj' },
  ],
};

test.use({ equityUniverse: cachedUniverse, quoteEnrichment: { '1.600001': { price: 10, pct: 1 } } });

test('the all-market listing pages one stable complete local universe snapshot', async ({ request, appUrl }) => {
  const page = async (number, version) => {
    const query = new URLSearchParams({
      fid: 'f12', po: '0', pn: String(number), pz: '2',
      fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',
    });
    if (version) query.set('uv', version);
    return (await request.get(appUrl + '/api/list?' + query.toString())).json();
  };

  const first = await page(1);
  expect(first).toMatchObject({
    code: 0,
    source: 'sina+xueqiu',
    total: 5,
    membershipCoverage: 'provider-complete',
    universeCapturedAt: capturedAt,
    pagination: { source: 'sina+xueqiu', nextPage: 2, complete: false, version: capturedAt },
  });
  expect(first.list.map(row => row.f12)).toEqual(['600001', '600002']);
  expect(first.list[0]).toMatchObject({ f2: null, status: 'active', market: 'SH' });

  const second = await page(2, first.pagination.version);
  const last = await page(3, first.pagination.version);
  expect(second.list.map(row => row.f12)).toEqual(['000001', '000002']);
  expect(last).toMatchObject({ pagination: { nextPage: null, complete: true, version: capturedAt } });
  expect(last.list.map(row => row.f12)).toEqual(['920001']);

  const beyond = await page(4, first.pagination.version);
  expect(beyond).toMatchObject({ code: 0, list: [], pagination: { nextPage: null, complete: false } });
});
test('a quote snapshot keeps every listed security when quote enrichment misses most rows', async ({ request, appUrl }) => {
  const initial = await request.get(appUrl + '/api/qb-snapshot?build=1');
  expect(initial.ok()).toBe(true);

  await expect.poll(async () => (await request.get(appUrl + '/api/qb-snapshot')).json(), { timeout: 10000 })
    .toMatchObject({
      code: 0,
      complete: true,
      universeComplete: true,
      membershipCoverage: 'provider-complete',
      universeCapturedAt: capturedAt,
      total: 5,
      listed: 5,
      quoteCoverage: { available: 1, total: 5 },
    });
  const snapshot = await (await request.get(appUrl + '/api/qb-snapshot')).json();
  expect(snapshot.secids).toHaveLength(5);
  expect(snapshot.rows['1.600001']).toMatchObject({ price: 10, status: 'active', market: 'SH' });
  expect(snapshot.rows['1.600002']).toMatchObject({ code: '600002', name: '沪市样本二' });
  expect(snapshot.rows['1.600002'].price).toBeNull();
  expect(snapshot.rows['0.920001']).toMatchObject({ code: '920001', status: 'active', market: 'BJ' });
});
