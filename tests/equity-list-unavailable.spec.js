const { test, expect } = require('./fixtures');

const rows = Array.from({ length: 500 }, (_, index) => ({
  f12: String(600001 + index),
  f13: 1,
  f14: '截断样本 ' + index,
  f2: 10,
  f3: 1,
}));

test.use({ equityUniverse: null, quoteListing: { rows } });

test('a 500-row all-market response without a validated list never claims complete coverage', async ({ request, appUrl }) => {
  const query = new URLSearchParams({
    fid: 'f12', po: '0', pn: '1', pz: '100',
    fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',
  });
  const response = await request.get(appUrl + '/api/list?' + query.toString());
  expect(await response.json()).toMatchObject({
    code: 1,
    total: 0,
    list: [],
    membershipCoverage: 'partial',
    pagination: { source: 'unavailable', nextPage: null, complete: false },
  });

  const status = await (await request.get(appUrl + '/api/equity-universe/status')).json();
  expect(status).toMatchObject({ membershipCoverage: 'partial', stale: false, total: 0 });
});
