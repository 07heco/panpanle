const { test, expect, useFixedMarket } = require('./fixtures');

test.use({ quoteSnapshot: {
  ts: Date.parse('2025-11-30T08:00:00Z'),
  total: 8,
  rows: Object.fromEntries([11, 10, 0, -3, -10, -11, null, '-'].map((pct, i) => [
    String(i), { pct, price: 10 },
  ])),
} });

test('market overview counts valid samples and keeps cached results through a refresh failure', async ({ page, request, appUrl }) => {
  const response = await request.get(appUrl + '/api/market/overview');
  const data = await response.json();
  expect(data).toMatchObject({ code: 0, total: 6, listed: 8, up: 2, flat: 1, down: 3, stale: true });
  expect(data.buckets.map(bucket => bucket.count)).toEqual([1, 1, 0, 0, 0, 1, 1, 0, 0, 1, 1]);
  await page.route('**/api/sectors?type=region', route => route.fulfill({ json: { code: 1 } }));
  await page.goto(appUrl + '/market/');
  await expect(page.getByText(/有效样本 6 \/ 8 只/)).toBeVisible();
  await expect(page.getByText(/较早缓存/)).toBeVisible();
  await expect(page.getByText('地区行情暂不可用。')).toBeVisible();
  await page.route('**/api/market/overview', route => route.fulfill({ status: 503 }));
  await page.getByRole('button', { name: '刷新行情' }).click();
  await expect(page.getByText(/保留上次结果/)).toBeVisible();
  await expect(page.getByText(/有效样本 6 \/ 8 只/)).toBeVisible();
});

async function mockRegions(page) {
  await useFixedMarket(page);
  await page.route('**/api/sectors?type=region', route => route.fulfill({ json: {
    code: 0, source: 'em-cache', cachedAge: 2,
    list: [{ code: 'diyu_110000', name: '北京', pct: 0.5 }, { code: 'BK0123', name: '广东', pct: -1 }],
  } }));
  await page.route('**/api/sector-stocks?*', route => route.fulfill({ json: { code: 0, total: 1,
    list: [{ code: '600000', symbol: 'sh600000', name: '样本证券', price: 10, pct: 0.5 }],
  } }));
  await page.route('**/api/ulist?*', route => route.fulfill({ json: {
    code: 0, list: [{ f12: '600000', f2: 10, f3: 0.5 }],
  } }));
}

test('desktop map and ranking share data and open the quote board', async ({ page, appUrl }) => {
  await mockRegions(page);
  await page.goto(appUrl + '/market/');
  const shape = page.getByRole('button', { name: '北京市' });
  await shape.click();
  await expect(page.getByText('北京市 0.50%', { exact: true }).last()).toBeVisible();
  await shape.dblclick();
  await expect(page).toHaveURL(/region=diyu_110000/);
  await expect(page.locator('#qb-hint')).toContainText('北京');
  await expect(page.getByRole('cell', { name: '+0.50%' })).toBeVisible();
  await page.getByRole('cell', { name: '样本证券' }).click();
  await expect(page.locator('#chart-stage')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('cell', { name: '样本证券' })).toBeVisible();
  await page.getByRole('link', { name: '板块讨论' }).click();
  await expect(page).toHaveURL(/community\/\?scope=region&key=diyu_110000/);
  await expect(page.locator('#panel-community')).toBeVisible();
  await page.locator('#user-back-btn').click();
  await expect(page).toHaveURL(/terminal\/\?region=diyu_110000/);
  await expect(page.getByRole('cell', { name: '样本证券' })).toBeVisible();
  await page.getByRole('button', { name: /返回市场概览/ }).click();
  await expect(page.getByRole('heading', { name: '地区涨跌榜' })).toBeVisible();
});

test('phone opens a region from the ranking without double tapping', async ({ browser, appUrl }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await mockRegions(page);
    await page.goto(appUrl + '/market/');
    const map = page.getByRole('heading', { name: '地区涨跌分布' });
    const ranking = page.getByRole('heading', { name: '地区涨跌榜' });
    await expect(ranking).toBeVisible();
    await expect(map).toBeHidden();
    await page.getByRole('button', { name: '地图', exact: true }).tap();
    await expect(map).toBeVisible();
    await expect(ranking).toBeHidden();
    await page.getByRole('button', { name: '地区榜', exact: true }).tap();
    await page.getByRole('list', { name: '跌幅榜' }).getByRole('button', { name: '广东 -1.00%' }).tap();
    await expect(page).toHaveURL(/region=BK0123/);
    await expect(page.locator('#qb-hint')).toContainText('广东');
    await expect(page.locator('#qb-table th[data-sort="amount"]')).toBeAttached();
    await page.getByRole('button', { name: /返回市场概览/ }).tap();
    await expect(page.getByText('东方财富缓存 · 缓存 2 分钟')).toBeVisible();
  } finally {
    await context.close();
  }
});

test.use({ sinaBoards: {
  diyu_650000: { rows: [
    { code: '600075', name: '新疆样本', symbol: 'sh600075', trade: '0.000', settlement: '3.630', changepercent: '0.000' },
    { code: '000002', name: '有报价样本', symbol: 'sz000002', trade: '7.00', changepercent: '1.00' },
    { code: '600000', name: '退市样本', symbol: 'sh600000', trade: '0.00' },
  ] },
  diyu_640000: { rows: [], total: 16, failPage: 1 },
  diyu_630000: { rows: [] },
  diyu_620000: { rows: Array.from({ length: 80 }, (_, i) => ({
    code: String(600100 + i), name: '已收到的成分股', trade: '2.00', changepercent: '1.00',
  })), total: 85, failPage: 2 },
} });

test('preserves unpriced constituents and distinguishes empty, failed and partial pages', async ({ page, request, appUrl }) => {
  const get = async node => (await request.get(appUrl + '/api/sector-stocks?node=' + node)).json();
  expect(await get('diyu_650000')).toMatchObject({ code: 0, total: 2, list: [
    { code: '000002', price: 7, pct: 1 },
    { code: '600075', price: null, pct: null },
  ] });
  expect(await get('diyu_640000')).toMatchObject({ code: 1, list: [] });
  expect(await get('diyu_630000')).toMatchObject({ code: 0, total: 0, list: [] });
  expect(await get('diyu_620000')).toMatchObject({ code: 0, total: 85, partial: true });

  await page.route('**/api/sectors?type=region', route => route.fulfill({ json: {
    code: 0, source: 'sina', list: [
      { code: 'diyu_650000', name: '新疆', pct: 1 },
      { code: 'diyu_640000', name: '宁夏', pct: 0 },
      { code: 'diyu_630000', name: '青海', pct: 0 },
      { code: 'diyu_620000', name: '甘肃', pct: 0 },
    ],
  } }));
  await page.goto(appUrl + '/market/');
  await page.getByRole('list', { name: '涨幅榜' }).getByRole('button', { name: /新疆/ }).click();
  await expect(page.locator('#qb-table tr[data-secid="1.600075"]').getByText('新疆样本')).toBeVisible();
  await expect(page.getByText(/部分报价暂缺/)).toBeVisible();
  await page.getByRole('button', { name: /返回市场概览/ }).click();
  await page.getByRole('list', { name: '涨幅榜' }).getByRole('button', { name: /宁夏/ }).click();
  await expect(page.getByText(/成分股加载失败/)).toBeVisible();
  await page.getByRole('button', { name: /返回市场概览/ }).click();
  await page.getByRole('list', { name: '涨幅榜' }).getByRole('button', { name: /青海/ }).click();
  await expect(page.getByText(/暂无成分股/)).toBeVisible();
  await page.getByRole('button', { name: /返回市场概览/ }).click();
  await page.getByRole('list', { name: '涨幅榜' }).getByRole('button', { name: /甘肃/ }).click();
  await expect(page.getByText(/名单部分加载/)).toBeVisible();
});
