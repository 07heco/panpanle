const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

test('monthly asset ranges use the natural month axis and the prior close only as a baseline', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('asset-period-password').digest('hex');
  const { token } = await (await request.post(appUrl + '/api/user/register', { data: { user: 'asset_period_user', hash } })).json();
  await request.post(appUrl + '/api/trade/state', { data: { token, state: {
    cash: 105000, capital: 100000, positions: {}, orders: [], pending: [], trades: [], intraday: [],
    equity: [
      { d: '2026-10-30', v: 100000 },
      { d: '2026-11-02', v: 101000 },
      { d: '2026-11-30', v: 105000 },
      { d: '2026-12-01', v: 120000 },
    ],
  } } });
  await useFixedMarket(page);
  await page.clock.install({ time: new Date('2026-12-03T02:00:00Z') });
  await page.addInitScript(value => {
    localStorage.setItem('tdx_token', value);
    window.__assetAxisDates = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (/^2026-\d\d-\d\d$/.test(String(text))) window.__assetAxisDates.push(String(text));
      return original.call(this, text, ...args);
    };
  }, token);
  await page.route('**/api/kline?*', route => route.fulfill({ json: { code: 0, list: [
    { timestamp: Date.parse('2026-10-30T00:00:00Z'), date: '2026-10-30', close: 100 },
    { timestamp: Date.parse('2026-11-02T00:00:00Z'), date: '2026-11-02', close: 101 },
    { timestamp: Date.parse('2026-11-30T00:00:00Z'), date: '2026-11-30', close: 105 },
    { timestamp: Date.parse('2026-12-01T00:00:00Z'), date: '2026-12-01', close: 120 },
    { timestamp: Date.parse('2026-12-03T00:00:00Z'), date: '2026-12-03', close: 105 },
  ] } }));
  await page.goto(appUrl + '/terminal/?view=user');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await page.getByRole('region', { name: '账户服务' }).getByRole('button', { name: '资产分析' }).click();
  const dialog = page.getByRole('dialog', { name: '资产分析' });
  await expect(dialog.locator('#asset-return')).toHaveText('0.00%');
  await expect.poll(() => page.evaluate(() => window.__assetAxisDates.at(-2))).toBe('2026-12-01');
  await expect.poll(() => page.evaluate(() => window.__assetAxisDates.at(-1))).toBe('2026-12-03');

  await dialog.locator('#asset-period button[data-period="previousMonth"]').click();
  await expect(dialog.locator('#asset-return')).toHaveText('5.00%');
  await expect.poll(() => page.evaluate(() => window.__assetAxisDates.at(-2))).toBe('2026-11-01');
  await expect.poll(() => page.evaluate(() => window.__assetAxisDates.at(-1))).toBe('2026-11-30');
});
