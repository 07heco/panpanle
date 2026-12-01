const { test, expect } = require('./fixtures');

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
  await page.route('**/api/sectors?type=region', route => route.fulfill({ json: {
    code: 0, source: 'em-cache', cachedAge: 2,
    list: [{ code: 'diyu_110000', name: '北京', pct: 0.5 }, { code: 'BK0123', name: '广东', pct: -1 }],
  } }));
  await page.route('**/api/sector-stocks?*', route => route.fulfill({ json: { code: 0, total: 1,
    list: [{ code: '600000', symbol: 'sh600000', name: '样本证券' }],
  } }));
  await page.route('**/api/ulist?*', route => route.fulfill({ json: {
    code: 0, list: [{ f12: '600000', f2: 10, f3: 0.5 }],
  } }));
}

test('desktop map and ranking share data and open closable region tabs', async ({ page, appUrl }) => {
  await mockRegions(page);
  await page.goto(appUrl + '/market/');
  const shape = page.getByRole('button', { name: '北京市' });
  await shape.click();
  await expect(page.getByText('北京市 0.50%', { exact: true }).last()).toBeVisible();
  await shape.dblclick();
  await expect(page.getByRole('heading', { name: '北京成分股' })).toBeVisible();
  await expect(page.getByRole('link', { name: '样本证券' })).toHaveAttribute('href', '/terminal/?secid=1.600000');
  await expect(page.getByRole('cell', { name: '0.50%' })).toBeVisible();
  await page.getByRole('button', { name: '关闭北京' }).click();
  await expect(page.getByRole('heading', { name: '地区涨跌' })).toBeVisible();
});

test('phone opens a region from the ranking without double tapping', async ({ browser, appUrl }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await mockRegions(page);
    await page.goto(appUrl + '/market/');
    await page.getByRole('button', { name: '广东 -1.00%' }).tap();
    await expect(page.getByRole('heading', { name: '广东成分股' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: '市场概览' }).tap();
    await expect(page.getByText('东方财富缓存 · 缓存 2 分钟')).toBeVisible();
  } finally {
    await context.close();
  }
});
