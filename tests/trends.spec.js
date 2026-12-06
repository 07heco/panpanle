const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

test.use({ trendsFixture: {
  now: '2026-12-02T09:26:00+08:00',
  eastmoney: {
    '1.600519': ['2026-12-02 09:30,10,10,10,10,0,0,10'],
    '0.000001': [
      '2026-12-01 15:00,10,10,10,10,30,30000,10',
      '2026-12-02 09:25,10,10,10,10,20,20000,10',
      '2026-12-02 09:30,10,10,10,10,333,333000,10',
    ],
  },
  tencent: { bj920002: { data: { date: '20261202', data: ['0930 11 78 85800'] } } },
} });

test('pre-open data keeps dated auction and previous-session points and omits opening placeholders', async ({ request, page, appUrl }) => {
  const get = async secid => (await request.get(appUrl + '/api/trends?secid=' + secid)).json();
  expect(await get('1.600519')).toMatchObject({ code: 0, source: 'eastmoney', preOpen: true, list: [] });
  expect(await get('0.000001')).toMatchObject({ code: 0, preOpen: true, list: [
    { time: '2026-12-01 15:00' },
    { time: '2026-12-02 09:25', volume: 20 },
  ] });
  expect(await get('0.920002')).toMatchObject({ code: 0, source: 'tencent', preOpen: true, list: [] });

  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.route('**/api/trends?*', route => route.continue());
  await page.goto(appUrl + '/terminal/?secid=1.600519');
  await page.locator('#period-tabs [data-mode="trends"]').click();
  await expect(page.locator('#trends-auction')).toHaveText('等待开盘，暂无当日竞价数据');
});
