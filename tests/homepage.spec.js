const { test, expect, authenticatePage } = require('./fixtures');

test('homepage fits desktop and phone viewports and loads the real workspace preview', async ({ page, appUrl }) => {
  const failedRequests = [];
  page.on('requestfailed', request => failedRequests.push(request.url()));

  await page.goto(appUrl + '/');
  await expect(page.getByRole('heading', { level: 1, name: '盘盘乐 A 股行情工作台' })).toBeVisible();

  const preview = page.getByRole('img', { name: '盘盘乐行情工作台界面，展示行情报价表、K 线图和盘口信息' });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);

  for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844], [360, 800], [320, 720]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(page.getByRole('link', { name: '注册 / 登录' })).toBeVisible();
    await expect(page.locator('.hero-actions .primary-action')).toBeVisible();
  }

  expect(failedRequests).toEqual([]);
});

test('phone navigation opens, follows section links and closes accessibly', async ({ browser, appUrl }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto(appUrl + '/');

    const menu = page.getByRole('button', { name: '打开导航' });
    const nav = page.getByRole('navigation', { name: '官网导航' });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(nav.getByRole('link', { name: '工作流' })).toBeHidden();

    await menu.tap();
    await expect(page.getByRole('button', { name: '关闭导航' })).toHaveAttribute('aria-expanded', 'true');
    await nav.getByRole('link', { name: '工作流' }).tap();
    await expect(page).toHaveURL(/#workflow$/);
    await expect(page.getByRole('button', { name: '打开导航' })).toHaveAttribute('aria-expanded', 'false');
  } finally {
    await context.close();
  }
});

test('homepage login and workspace actions reach their existing pages', async ({ page, request, appUrl }) => {
  await page.goto(appUrl + '/');
  await page.getByRole('link', { name: '注册 / 登录' }).click();
  await expect(page).toHaveURL(appUrl + '/account/?panel=login');
  await expect(page.locator('#panel-login')).toBeVisible();

  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/');
  await page.locator('.hero-actions .primary-action').click();
  await expect(page).toHaveURL(appUrl + '/terminal/');
  await expect(page.locator('#quote-board')).toBeVisible();
});

test('stock deep links from the former homepage route still reach the analysis page', async ({ page, request, appUrl }) => {
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/?secid=1.600000');
  await expect(page.locator('#chart-container')).toBeVisible({ timeout: 10000 });
  await expect(page).toHaveURL(/\/terminal\/\?secid=1\.600000$/);
  await page.waitForFunction(() => typeof ChartMod !== 'undefined');
  expect(await page.evaluate(() => [App.view, App.secid])).toEqual(['analysis', '1.600000']);
});

test('legacy user routes redirect to the terminal and retain the requested panel', async ({ page, appUrl }) => {
  await page.goto(appUrl + '/?view=user&panel=trade');
  await expect(page).toHaveURL(appUrl + '/terminal/?view=user&panel=trade');
  await expect(page.locator('#panel-login')).toBeVisible();
});
