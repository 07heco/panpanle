const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

const sinaRegionFixture = Object.fromEntries(Array.from({ length: 31 }, (_, index) => [
  'diyu_' + String(110000 + index),
  `1,Region${index},31,x,x,${index === 0 ? 2.5 : index / 10},x,x,600000,1.2,10,x,Leader${index}`,
]));
const oldEastmoneyRegions = Array.from({ length: 31 }, (_, index) => ({
  code: 'BK' + String(1000 + index),
  name: 'OldRegion' + index,
  type: 'region',
  pct: 90 - index,
}));

test.use({
  sinaRegionFixture,
  sectorCache: { region: { ts: Date.now() - 15 * 60 * 1000, list: oldEastmoneyRegions } },
});

test('fresh Sina region API wins over an older Eastmoney region cache', async ({ request, appUrl }) => {
  const response = await request.get(appUrl + '/api/market/region');
  expect(response.status()).toBe(200);

  const data = await response.json();
  expect(data).toMatchObject({ code: 0, source: 'sina', list: expect.any(Array) });
  expect(data.list).toHaveLength(31);
  expect(data.list[0]).toMatchObject({ code: 'diyu_110030', name: 'Region30', pct: 3 });
  expect(data.ts).toEqual(expect.any(Number));
  const cached = await (await request.get(appUrl + '/api/market/region')).json();
  expect(cached).toMatchObject({ code: 0, source: 'sina', ts: data.ts });
});

async function mockOverview(page, request, appUrl) {
  await authenticatePage(page, request, appUrl);
  await useFixedMarket(page);
  await page.route('**/api/market/overview', route => route.fulfill({ json: {
    code: 0, total: 1, listed: 1, up: 1, flat: 0, down: 0, avg: 1,
    buckets: [], source: 'light', stale: false, ts: Date.now(), dataTs: Date.now(),
  } }));
}

test('market page uses fresh region data first and shows its update time', async ({ page, request, appUrl }) => {
  await mockOverview(page, request, appUrl);
  const timestamp = Date.parse('2026-12-04T02:00:00Z');
  let fallbackRequests = 0;
  await page.route('**/api/market/region', route => route.fulfill({ json: {
    code: 0, source: 'sina', ts: timestamp,
    list: [{ code: 'diyu_110000', name: '北京市', pct: 2.5 }],
  } }));
  await page.route('**/api/sectors?type=region', route => {
    fallbackRequests++;
    return route.fulfill({ json: {
      code: 0, source: 'em-cache', cachedAt: timestamp - 15 * 60 * 1000, cachedAge: 15,
      list: [{ code: 'BK0001', name: '旧地区缓存', pct: 99 }],
    } });
  });

  await page.goto(appUrl + '/market/');
  const ranking = page.locator('#market-region-ranking');
  await expect(ranking.getByRole('button', { name: /北京市.*2.50%/ }).first()).toBeVisible();
  await expect(ranking.getByText(/新浪.*更新于/)).toBeVisible();
  await expect(ranking.getByText('旧地区缓存')).toHaveCount(0);
  await expect(page.locator('#market-region-map').getByRole('button', { name: '北京市' }).locator('title'))
    .toHaveText('北京市 2.50%');
  expect(fallbackRequests).toBe(0);
});

test('market page falls back to the existing region endpoint when Sina is unavailable', async ({ page, request, appUrl }) => {
  await mockOverview(page, request, appUrl);
  let liveRequests = 0;
  await page.route('**/api/market/region', route => {
    liveRequests++;
    return route.fulfill({ json: { code: 1, msg: '新浪地区行情暂不可用', list: [] } });
  });
  await page.route('**/api/sectors?type=region', route => route.fulfill({ json: {
    code: 0, source: 'em-cache', cachedAt: Date.parse('2026-12-04T01:00:00Z'), cachedAge: 15,
    list: [{ code: 'BK0001', name: '缓存地区', pct: 1.25 }],
  } }));

  await page.goto(appUrl + '/market/');
  await expect(page.locator('#market-region-ranking').getByRole('button', { name: /缓存地区.*1.25%/ }).first()).toBeVisible();
  await expect(page.locator('#market-region-ranking').getByText(/东方财富缓存.*已缓存 15 分钟/)).toBeVisible();
  expect(liveRequests).toBe(1);
});

test('manual refresh requests current region data again', async ({ page, request, appUrl }) => {
  await mockOverview(page, request, appUrl);
  let liveRequests = 0;
  await page.route('**/api/market/region', route => {
    liveRequests++;
    return route.fulfill({ json: {
      code: 0, source: 'sina', ts: Date.now(),
      list: [{ code: 'diyu_110000', name: '北京市', pct: 2.5 }],
    } });
  });
  await page.goto(appUrl + '/market/');
  await expect.poll(() => liveRequests).toBe(1);
  await page.getByRole('button', { name: '刷新行情' }).click();
  await expect.poll(() => liveRequests).toBe(2);
});

test('market overview refreshes every ten seconds during continuous trading', async ({ page, request, appUrl }) => {
  await page.clock.install({ time: new Date('2026-12-07T13:05:00+08:00') });
  await authenticatePage(page, request, appUrl);
  await useFixedMarket(page);
  let overviewRequests = 0;
  await page.route('**/api/market/overview', route => {
    overviewRequests++;
    return route.fulfill({ json: {
      code: 0, total: 1, listed: 1, up: 1, flat: 0, down: 0, avg: 1,
      buckets: [], source: 'light', stale: false, ts: Date.now(), dataTs: Date.now(),
    } });
  });
  await page.route('**/api/market/region', route => route.fulfill({ json: {
    code: 0, source: 'sina', ts: Date.now(), list: [{ code: 'diyu_110000', name: '北京市', pct: 1 }],
  } }));
  await page.goto(appUrl + '/market/');
  await expect.poll(() => overviewRequests).toBe(1);
  await page.clock.fastForward(5000);
  expect(overviewRequests).toBe(1);
  await page.clock.fastForward(5000);
  await expect.poll(() => overviewRequests).toBe(2);
});
