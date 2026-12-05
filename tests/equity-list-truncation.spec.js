const { test, expect } = require('./fixtures');

const capturedAt = '2026-12-05T01:00:00.000Z';
const total = 501;
const cachedUniverse = {
  schemaVersion: 1,
  capturedAt,
  membershipCoverage: 'provider-complete',
  authority: { verified: false, source: null, checkedAt: null },
  sourceCounts: [{ name: 'fixture', market: 'SH', reported: total, received: total, unique: total, error: null }],
  total,
  securities: Array.from({ length: total }, (_, index) => ({
    market: 'SH',
    code: String(600001 + index),
    name: '沪市完整名单 ' + index,
    status: 'active',
    source: 'fixture',
  })),
};
const cappedRows = Array.from({ length: 500 }, (_, index) => ({
  f12: String(600001 + index),
  f13: 1,
  f14: '东财截断样本 ' + index,
  f2: 10,
  f3: 1,
}));

test.use({ equityUniverse: cachedUniverse, quoteListing: { rows: cappedRows } });

test('uses the independently validated list when Eastmoney reports only 500 of 501 securities', async ({ request, appUrl }) => {
  const query = new URLSearchParams({
    fid: 'f12', po: '0', pn: '1', pz: '100',
    fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',
  });
  const result = await (await request.get(appUrl + '/api/list?' + query)).json();

  expect(result).toMatchObject({ code: 0, source: 'sina+xueqiu', total, membershipCoverage: 'provider-complete' });
  expect(result.list).toHaveLength(100);
});
