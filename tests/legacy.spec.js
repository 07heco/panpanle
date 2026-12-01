const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket, candles } = require('./fixtures');

test('an existing stock deep link opens the chart and a double click opens its historical intraday chart', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/?secid=1.600519&name=%E6%B5%8B%E8%AF%95%E8%82%A1');
  await expect.poll(() => page.evaluate(() => ChartMod.lastKline?.length)).toBe(candles.length);
  expect(await page.evaluate(() => ({ view: App.view, symbol: App.secid }))).toEqual({
    view: 'analysis',
    symbol: '1.600519',
  });

  const point = await page.evaluate(() => {
    const candle = ChartMod.lastKline[5];
    const { x, y } = ChartMod.chart.convertToPixel(
      { timestamp: candle.timestamp, value: candle.close }, { paneId: 'candle_pane', absolute: true },
    );
    const rect = document.getElementById('chart-container').getBoundingClientRect();
    return { x: rect.left + x, y: rect.top + y };
  });
  await expect(page.locator('#draw-brush .ds-color.active')).toBeVisible();
  await page.mouse.move(point.x, point.y);
  await page.mouse.dblclick(point.x, point.y);
  await expect.poll(() => page.evaluate(() => ChartMod.minlineDate)).toBe('2026-11-23');
  await expect(page.locator('#minline-back')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => ChartMod.mode)).toBe('kline');

  await page.evaluate(() => App.selectSymbol('0.000001', '另一只股票'));
  await expect.poll(() => page.evaluate(() => ChartMod.secid)).toBe('0.000001');
});

test('the existing login API and page restore a saved paper-trading account', async ({ page, request, appUrl }) => {
  const user = 'baseline_trader';
  const password = 'test-only-password';
  const hash = createHash('sha256').update(password).digest('hex');
  const post = async (pathname, data) => (await request.post(appUrl + pathname, { data })).json();
  const registered = await post('/api/user/register', { user, hash });
  expect(registered).toMatchObject({ code: 0, user });

  const state = { cash: 54321, positions: {}, trades: [], equity: [] };
  expect(await post('/api/trade/state', { token: registered.token, state })).toEqual({ code: 0 });
  await useFixedMarket(page);
  await page.goto(appUrl);
  await page.locator('[data-view="user"]').click();
  await page.locator('#panel-account .ah-grid-item[data-act="login"]').click();
  await expect(page.locator('#login-user')).toBeVisible();
  await page.locator('#login-user').fill(user);
  await page.locator('#login-pwd').fill(password);
  await page.locator('#login-submit').click();
  await expect(page.locator('#user-session')).toContainText(user);
  await expect.poll(() => page.evaluate(() => Trade.state.cash)).toBe(54321);
  await page.reload();
  await expect.poll(() => page.evaluate(() => [UserMod.current(), Trade.state.cash])).toEqual([user, 54321]);
});

test('the existing data center loads the published summary and opens a stock', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  const date = '20261127';
  const summary = require('./fixtures/offline/daily_stats.json');
  const day = summary.dates.find(row => row[0] === date);
  await page.route('**/data/offline/daily_stats.json?*', route =>
    route.fulfill({ json: { ...summary, dates: [day] } }));
  await page.goto(appUrl);
  await page.locator('[data-view="offline"]').click();
  const row = page.locator('#dc-top tbody tr[data-code]').first();
  await expect(row).toBeVisible();
  const code = await row.getAttribute('data-code');
  await row.click();
  // The sample gainers include a Beijing Stock Exchange code.
  expect(code).toMatch(/^92/);
  await expect.poll(() => page.evaluate(() => [App.view, App.secid])).toEqual(['analysis', '0.' + code]);
});
