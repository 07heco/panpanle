const { test, expect } = require('./fixtures');

const regionRows = Array.from({ length: 31 }, (_, index) => ({
  f12: 'BK' + String(1000 + index),
  f14: '地区' + index,
  f3: index / 10,
  f104: 20 + index,
  f105: 1,
  f106: 10 + index,
  f128: '领涨股' + index,
  f136: index / 5,
}));

test.use({ quoteListing: { rows: regionRows } });

test('returns all region boards with map and breadth fields', async ({ request, appUrl }) => {
  const response = await request.get(appUrl + '/api/sectors?type=region');
  const result = await response.json();
  expect(result).toMatchObject({ code: 0, source: 'eastmoney' });
  expect(result.list).toHaveLength(31);
  expect(result.list.find(row => row.code === 'BK1000')).toMatchObject({
    code: 'BK1000', name: '地区0', type: 'region', typeLabel: '地域',
    pct: 0, count: 31, up: 20, flat: 1, down: 10,
    leader: { name: '领涨股0', pct: 0 },
  });
});
