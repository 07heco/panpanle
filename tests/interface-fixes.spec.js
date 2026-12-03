const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

test('the stock chart has a tappable area in a short landscape viewport', async ({ page, appUrl }) => {
  await page.setViewportSize({ width: 820, height: 400 });
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?secid=1.600519');
  await expect(page.locator('#chart-stage')).toBeInViewport({ ratio: 0.5 });
});

test('the classic profile address opens the working profile form', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('profile-fixture').digest('hex');
  const result = await (await request.post(appUrl + '/api/user/register', { data: { user: 'classic_profile_fix', hash } })).json();
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), result.token);
  await useFixedMarket(page);
  await page.goto(appUrl + '/?view=user&panel=profile');
  await expect(page.getByRole('button', { name: '保存资料' })).toBeVisible();
});
