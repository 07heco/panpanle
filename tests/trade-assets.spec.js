const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

test.use({ timezoneId: 'America/Los_Angeles' });

test('classic order confirmation accepts one order per dialog and keeps account values consistent', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('temporary-only-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const { token } = await post('user/register', { user: 'asset_trial', hash });
  await useFixedMarket(page);
  await page.route('**/api/orderbook?*', route => route.fulfill({ json: { code: 0, data: { f43: 10, f39: 10, f19: 10, f60: 10 } } }));
  await page.clock.install({ time: new Date('2026-11-29T16:01:00Z') });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), token);
  await page.goto(appUrl + '/terminal/?view=user&panel=trade');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await page.locator('#btn-buy').click();
  await expect(page.locator('#modal-symbol')).toHaveText('请选择股票');
  await expect(page.locator('#modal-confirm')).toBeDisabled();
  await page.locator('#modal-cancel').click();

  await page.evaluate(() => App.selectSymbol('1.600000', '样本股票'));
  expect(await page.evaluate(() => Trade.todayStr())).toBe('2026-11-30');

  await page.locator('#btn-buy').click();
  await expect(page.locator('#modal-price')).toHaveValue('10');
  await expect(page.locator('label[for="modal-code"]')).toHaveText('代码或名称');
  await page.route('**/api/search?*', route => route.fulfill({ json: { code: 0, list: [
    { secid: '1.000001', name: '上证指数' }, { secid: '1.600519', name: '贵州茅台' },
    { secid: '1.600000', name: '浦发银行' },
  ] } }));
  await page.locator('#modal-code').fill('茅台');
  await page.locator('#modal-code').press('Enter');
  await expect(page.locator('#modal-code-list').getByText('上证指数')).toHaveCount(0);
  await page.getByRole('button', { name: '600519 贵州茅台' }).click();
  await expect(page.locator('#modal-symbol')).toContainText('600519');
  await page.locator('#modal-code').fill('浦发');
  await page.locator('#modal-code').press('Enter');
  await page.getByRole('button', { name: '600000 浦发银行' }).click();
  await expect(page.locator('#modal-price')).toHaveValue('10');
  await page.locator('#modal-shares').fill('100');
  await page.locator('#modal-confirm').evaluate(button => {
    button.click();
    button.click();
  });
  await expect.poll(() => page.evaluate(() => Trade.state.pending.length)).toBe(1);
  expect(await page.evaluate(() => Trade.totalAssets())).toBe(1000000);
  expect(await page.evaluate(() => Trade.frozenCash())).toBeCloseTo(1005.01);
  await page.clock.fastForward(3000);
  await page.locator('#btn-buy').click();
  await expect(page.locator('#modal-price')).toHaveValue('10');
  await page.locator('#modal-shares').fill('200');
  await page.locator('#modal-confirm').click();
  await expect.poll(() => page.evaluate(() => Trade.state.pending.length)).toBe(2);
  await page.clock.fastForward(3000);
  await page.evaluate(() => {
    Trade.cancelOrder(Trade.state.pending[0].id);
    Trade.isTradeTime = () => true;
    Trade.matchAll({ '1.600000': 10 });
  });
  expect(await page.evaluate(() => typeof Trade === 'undefined' ? NaN : Trade.totalAssets())).toBeCloseTo(999994.99);
  expect(await page.evaluate(() => Trade.frozenCash())).toBe(0);
  await page.clock.setSystemTime(new Date('2026-11-30T16:01:00Z'));
  await page.locator('#btn-sell').click();
  await expect(page.locator('#modal-price')).toHaveValue('10');
  await page.locator('#modal-shares').fill('100');
  await page.locator('#modal-confirm').click();
  await expect(page.locator('#modal-msg')).toContainText('委托已提交');
  await page.clock.fastForward(3000);
  await expect(page.locator('#position-table')).toContainText('冻结 100 股');
  expect(await page.evaluate(() => typeof Trade === 'undefined' ? NaN : Trade.totalAssets())).toBeCloseTo(999994.99);
  await expect.poll(async () => (await post('trade/getstate', { token })).state?.pending?.[0]?.side).toBe('S');

  await page.goto(appUrl + '/account/');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  expect(await page.evaluate(() => Trade.totalAssets())).toBeCloseTo(999994.99);
  await expect(page.locator('#ah-assets > .ah-asset')).toHaveCount(6);
  await page.locator('#ah-hold').click();
  await expect(page.getByText('冻结 100 股').first()).toBeVisible();
});

test('asset analysis uses Beijing week boundaries and compares matching benchmark dates', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('temporary-only-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const { token } = await post('user/register', { user: 'asset_week', hash });
  await post('trade/state', { token, state: { cash: 102000, capital: 100000,
    equity: [{ d: '2026-11-26', v: 100000 }, { d: '2026-11-27', v: 101000 }, { d: '2026-11-30', v: 102000 }],
    intraday: [{ t: Date.parse('2026-11-30T09:32:00+08:00'), v: 101300 }] } });
  await useFixedMarket(page);
  await page.route('**/api/kline?*', route => route.fulfill({ json: { code: 0, list: [
    { timestamp: Date.parse('2026-11-27T00:00:00+08:00'), close: 100 },
    { timestamp: Date.parse('2026-11-30T00:00:00+08:00'), close: 102 },
  ] } }));
  await page.clock.install({ time: new Date('2026-11-29T16:01:00Z') });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), token);
  await page.goto(appUrl + '/terminal/?view=user');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await page.getByRole('region', { name: '账户服务' }).getByRole('button', { name: '资产分析' }).click();
  const dialog = page.getByRole('dialog', { name: '资产分析' });
  await expect(dialog).toBeVisible();
  expect(await dialog.locator('#asset-chart').evaluate(canvas => canvas.clientHeight)).toBeGreaterThan(400);
  await dialog.getByRole('radio', { name: '沪深300' }).check();
  await expect(dialog.locator('#asset-benchmark-name')).toHaveText('沪深300');
  await dialog.getByRole('radio', { name: '上证指数' }).check();
  await dialog.getByRole('button', { name: '本周' }).click();
  await expect(dialog.getByText('1,000.00 元')).toBeVisible();
  await expect(dialog.locator('#asset-return')).toHaveText('0.99%');
  await expect(dialog.getByText('2.00%', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '总资产' }).click();
  await expect(dialog.getByText('102,000.00 元')).toBeVisible();
  const extremes = dialog.getByRole('checkbox', { name: '标注极值' });
  const extremeValues = dialog.locator('#asset-extreme-values');
  await page.setViewportSize({ width: 390, height: 844 });
  await extremes.check();
  await expect(extremeValues).toHaveText('最高 102,000.00 元 · 最低 102,000.00 元');
  await dialog.getByRole('button', { name: '全部' }).click();
  await expect(extremeValues).toHaveText('最高 102,000.00 元 · 最低 100,000.00 元');
  await dialog.getByRole('button', { name: '收益率' }).click();
  await expect(extremeValues).toHaveText('最高 2.00% · 最低 0.00%');
  await extremes.uncheck();
  await expect(extremeValues).toBeHidden();
  await page.clock.setSystemTime(new Date('2026-11-30T09:45:00+08:00'));
  await page.route('**/api/trends?*', route => route.fulfill({ json: { code: 0, preClose: 100, list: [
    { time: '2026-11-27 09:30', price: 111 },
    { time: '2026-11-30 09:30', price: 101 },
    { time: '2026-11-30 09:40', price: 103 },
  ] } }));
  await dialog.getByRole('button', { name: '当日' }).click();
  await expect(dialog.locator('#asset-index-return')).toHaveText('3.00%');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();
});
