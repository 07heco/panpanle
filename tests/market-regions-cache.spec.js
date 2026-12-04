const { test, expect } = require('./fixtures');

const regionList = Array.from({ length: 31 }, (_, index) => ({
  code: 'BK' + String(1000 + index),
  name: '地区' + index,
  type: 'region',
  typeLabel: '地域',
  pct: index / 10,
  count: 31,
  up: 20,
  flat: 1,
  down: 10,
  leader: { name: '领涨股' + index, pct: index / 5 },
}));

test.use({ sectorCache: { region: { ts: Date.now(), list: regionList } } });

test('returns the cached full region list when Eastmoney is unavailable', async ({ request, appUrl }) => {
  const response = await request.get(appUrl + '/api/sectors?type=region');
  const result = await response.json();
  expect(result).toMatchObject({ code: 0, source: 'em-cache' });
  expect(result.list).toHaveLength(31);
  expect(result.list.find(row => row.code === 'BK1000')).toMatchObject({ code: 'BK1000', type: 'region', count: 31 });
});
