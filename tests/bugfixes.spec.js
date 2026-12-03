const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

const day = '2026-11-27';
const orderbook = { code: 0, data: { f43: 10, f39: 10, f19: 9.8, f60: 10 } };

async function signIn(page, request, appUrl, user) {
  const password = 'local-regression-password';
  const hash = createHash('sha256').update(password).digest('hex');
  const response = await request.post(appUrl + '/api/user/register', { data: { user, hash } });
  expect(await response.json()).toMatchObject({ code: 0 });
  await page.getByLabel('账号', { exact: true }).fill(user);
  await page.getByLabel('交易密码', { exact: true }).fill(password);
  await page.locator('#login-submit').click();
}

async function historyFixture(page, dates = [day]) {
  await useFixedMarket(page);
  await page.route('**/api/hist/meta', route => route.fulfill({ json: {
    dates, first: dates[0], last: dates.at(-1), source: 'mysql',
  } }));
  await page.route('**/api/hist/day?*', route => route.fulfill({ json: {
    date: day, sort: 'amt', dir: 'desc', total: 0, rows: [],
  } }));
}

test('market overview can leave for quotes without hiding the application', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/market/');
  await expect(page.locator('.market-page')).toBeVisible();
  await page.locator('#main-nav [data-view=quote]').click();
  await expect(page.locator('#quote-board')).toBeVisible({ timeout: 3500 });
  await expect(page.locator('#main-nav')).toBeVisible();
  await page.locator('#main-nav [data-view=analysis]').click();
  await expect(page.locator('body')).toHaveClass(/view-analysis.*wl-expanded|wl-expanded.*view-analysis/);
  await page.goBack();
  await expect(page.locator('#quote-board')).toBeVisible();
});

test('browser back and forward restore the selected main navigation views', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/market/');
  const nav = page.locator('#main-nav');
  await nav.getByRole('link', { name: '数据中心' }).click();
  await expect(page.locator('#dc-date-label')).not.toHaveText('--');
  await nav.getByRole('link', { name: '我的账户' }).click();
  await expect(page.locator('#panel-login')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#offline-view')).toBeVisible({ timeout: 3500 });
  await page.goForward();
  await expect(page.locator('#panel-login')).toBeVisible();
  await page.reload();
  await expect(page.locator('#panel-login')).toBeVisible();
});

test('community sign-in and its return button preserve the selected stock', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  const stockCommunity = appUrl + '/community/?secid=1.600519';
  const loginLink = page.getByRole('link', { name: '登录后查看社区' });
  await page.goto(stockCommunity);
  await loginLink.click();
  await expect(page.locator('#panel-login')).toBeVisible();
  await page.locator('#user-back-btn').click();
  await expect(page).toHaveURL(stockCommunity, { timeout: 3500 });
  await loginLink.click();
  await signIn(page, request, appUrl, 'bugfix_community');
  await expect(page).toHaveURL(stockCommunity);
  await expect(page.getByRole('button', { name: '个股社区', exact: true })).toHaveAttribute('aria-pressed', 'true');
});
