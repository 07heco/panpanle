const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

const password = 'auth-gate-regression-password';
const hash = createHash('sha256').update(password).digest('hex');

test('业务入口在未登录时统一进入登录注册页', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/');
  await expect(page.locator('.hero')).toBeVisible();
  for (const path of ['/terminal/', '/history/', '/data-center/', '/market/', '/community/', '/returns/', '/account/', '/?view=user&panel=trade']) {
    await page.goto(appUrl + path);
    await expect(page).toHaveURL(/\/account\/\?panel=login&returnTo=/);
    await expect(page.locator('#panel-login')).toBeVisible();
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
  }
});

test('注册后返回原始业务页面且不会读取游客模拟盘', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await page.addInitScript(() => localStorage.setItem('tdx_trade_v1', JSON.stringify({ cash: 123456 })));
  await page.goto(appUrl + '/market/?scope=all');
  await page.locator('#login-user').fill('auth_gate_user');
  await page.locator('#login-pwd').fill(password);
  await page.locator('#register-submit').click();
  await expect(page).toHaveURL(/\/market\/\?scope=all$/);
  await expect(page.locator('.market-page')).toBeVisible();
  expect(await page.evaluate(() => Trade.state.cash)).toBe(1000000);
  const token = await page.evaluate(() => PanpanleSession.token());
  expect(token).toBeTruthy();
  expect((await (await request.post(appUrl + '/api/user/session', { data: { token } })).json()).code).toBe(0);
});
