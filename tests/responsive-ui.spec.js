const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

test('account overview fits both layouts and preserves amount privacy', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('temporary-only-password').digest('hex');
  const registration = await request.post(appUrl + '/api/user/register', { data: { user: 'account_layout', hash } });
  const { token } = await registration.json();
  await page.addInitScript(value => localStorage.setItem('tdx_token', value), token);
  await useFixedMarket(page);
  await page.goto(appUrl + '/account/');
  const account = page.locator('#panel-account');
  await expect(account.getByRole('heading', { name: '我的账户' })).toBeVisible();
  await expect(account.getByRole('button', { name: '资产分析', exact: true })).toHaveCount(1);
  await expect(account.getByRole('link', { name: '用户资料', exact: true })).toHaveCount(1);
  await account.getByRole('button', { name: '隐藏资产金额' }).click();
  await expect(page.locator('#ah-total')).toHaveText('****');
  await page.reload();
  await expect(page.locator('#ah-total')).toHaveText('****');
  await account.getByRole('button', { name: '显示资产金额' }).click();
  await expect(page.locator('#ah-total')).not.toHaveText('****');
  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => account.locator('.acct-home').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(account.getByRole('button', { name: '买入', exact: true })).toBeVisible();
  }
});

for (const [device, width, height, touch] of [['desktop', 1280, 800, false], ['phone', 390, 844, true]]) {
  test.describe(device, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

    test('sign-in resumes the selected stock order and cancellation returns its funds', async ({ page, request, appUrl }) => {
      const user = 'responsive_' + device;
      const password = 'temporary-only-password';
      const hash = createHash('sha256').update(password).digest('hex');
      const registration = await request.post(appUrl + '/api/user/register', { data: { user, hash } });
      expect(await registration.json()).toMatchObject({ code: 0 });
      await useFixedMarket(page);
      await page.route('**/api/orderbook?*', route => route.fulfill({ json: {
        code: 0, data: { f43: 10, f39: 10, f19: 10, f60: 10 },
      } }));
      await page.clock.install({ time: new Date('2026-11-29T16:01:00Z') });
      await page.goto(appUrl + '/account/?panel=login&returnTo=' + encodeURIComponent('/terminal/?secid=1.600000'));
      await page.getByLabel('账号', { exact: true }).fill(user);
      await page.getByLabel('交易密码', { exact: true }).fill(password);
      await page.locator('#login-submit').click();
      await expect(page).toHaveURL(/\/terminal\/\?secid=1\.600000$/);
      await page.getByRole('button', { name: '模拟买入' }).click();
      const dialog = page.getByRole('dialog', { name: '买入' });
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#modal-symbol')).toContainText('600000');
      await expect(dialog.getByLabel('价格')).toHaveValue('10');
      await dialog.getByRole('button', { name: '确认买入' }).click();
      await expect(dialog.getByRole('status')).toContainText('委托已提交');
      await expect.poll(() => page.evaluate(() => Trade.frozenCash())).toBeCloseTo(1005.01);
      await expect.poll(() => page.evaluate(() => !Trade.sync.session.saving && !Trade.sync.session.pending)).toBe(true);
      await page.clock.fastForward(3000);
      await expect(dialog).toBeHidden();
      await page.goto(appUrl + '/terminal/?view=user&panel=orders');
      const order = page.locator('#orders-table tr').filter({ hasText: '600000' });
      await expect(order).toContainText('排队中');
      await order.getByRole('button', { name: '撤单', exact: true }).click();
      await expect(order).toContainText('已撤单');
      await expect.poll(() => page.evaluate(() => Trade.frozenCash())).toBe(0);
      expect(await page.evaluate(() => Trade.totalAssets())).toBe(1000000);
    });
  });
}

test('both entry points fit selected phone widths and the daily rankings retain their date', async ({ browser, request, appUrl }) => {
  for (const width of [360, 390, 430]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      await authenticatePage(page, request, appUrl);
      await useFixedMarket(page);
      for (const [route, visible] of [
        ['/', '.hero'],
        ['/terminal/', '#quote-board'],
        ['/terminal/?secid=1.600000', '#chart-stage'],
        ['/market/', '.market-page'],
        ['/history/?date=2026-11-27', '#hist-view'],
        ['/account/', '#panel-account'],
        ['/terminal/?view=user&panel=trade', '#panel-trade'],
        ['/data-center/?date=20251112', '#offline-view'],
      ]) {
        await page.goto(appUrl + route);
        await expect(page.locator(visible)).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBe(width);
      }
      await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
      const toggle = page.getByRole('group', { name: '日榜类型' });
      await toggle.getByRole('button', { name: '跌幅榜' }).tap();
      await expect(page.getByRole('region', { name: '跌幅榜' })).toBeVisible();
      await expect(page.getByRole('region', { name: '涨幅榜' })).toBeHidden();
      await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
    } finally {
      await context.close();
    }
  }
});

test('desktop navigation removes the quote grid on other pages and the data center does not request history', async ({ page, request, appUrl }) => {
  await authenticatePage(page, request, appUrl);
  await useFixedMarket(page);
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0, total: 1, pagination: { source: 'eastmoney', nextPage: null, complete: true },
    list: [{ f12: '600000', f13: 1, f14: '样本股', f2: 10 }],
  } }));
  const nav = page.getByRole('navigation', { name: '主导航' });
  await page.goto(appUrl + '/terminal/');
  await expect(page.getByRole('complementary', { name: '证券摘要' })).toBeVisible();
  await nav.getByRole('link', { name: '我的账户' }).click();
  await expect(page.locator('#panel-account')).toBeVisible();
  await expect(page.locator('#quote-board')).toBeHidden();
  await expect(page.locator('#bottom-toggle')).toBeHidden();
  await nav.getByRole('link', { name: '行情报价' }).click();
  const spy = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/hist/')) spy.push(request.url());
  });
  await nav.getByRole('link', { name: '数据中心' }).click();
  await expect(page.locator('#dc-date-label')).not.toHaveText('--');
  await expect(page.locator('#hh-status')).toBeHidden();
  await expect(page.locator('#quote-board')).toBeHidden();
  expect(spy).toEqual([]);
  const date = await page.locator('#dc-date-label').innerText();
  await page.locator('#dc-history-link').click();
  await expect(page).toHaveURL(new RegExp('/history/\\?date=' + date.replaceAll('-', '')));
  await expect(page.locator('#hh-status')).toBeVisible();
});

test('navigation icons and links remain usable across both layout boundaries', async ({ page, request, appUrl }) => {
  await authenticatePage(page, request, appUrl);
  await useFixedMarket(page);
  const nav = page.getByRole('navigation', { name: '主导航' });
  const home = page.locator('#topbar').getByRole('link', { name: '盘盘乐', exact: true });
  const logo = home.locator('img');
  for (const route of ['/terminal/']) {
    await page.goto(appUrl + route);
    await expect(nav.getByRole('link', { name: '行情报价' })).toHaveAttribute('aria-current', 'page');
    for (const width of [320, 760, 761, 820, 900, 901, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(logo).toBeVisible();
      await expect.poll(() => logo.evaluate(image => {
        const logoBounds = image.getBoundingClientRect();
        const searchBounds = document.getElementById('search-input').getBoundingClientRect();
        return image.complete && image.naturalWidth > 0 && logoBounds.width > 0
          && logoBounds.left >= 0 && logoBounds.right < searchBounds.left;
      }), `Logo on ${route} @ ${width}px`).toBe(true);
      const count = width <= 760 ? 5 : 8;
      const links = nav.locator('a:visible');
      await expect(links, `${route} @ ${width}px`).toHaveCount(count);
      await expect.poll(() => links.evaluateAll(items => items.filter(link => {
        const icon = link.querySelector('svg[aria-hidden="true"] use');
        const shape = icon?.getBBox();
        const rect = link.getBoundingClientRect();
        return shape?.width > 0 && shape.height > 0
          && link.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }).length), `${route} @ ${width}px`).toBe(count);
      expect(await nav.evaluate(el => el.scrollWidth - el.clientWidth), `${route} @ ${width}px`).toBeLessThanOrEqual(1);
    }
  }
  await page.setViewportSize({ width: 1024, height: 360 });
  const community = nav.getByRole('link', { name: '社区', exact: true });
  await community.focus();
  await expect(community).toBeInViewport({ ratio: 1 });

  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await expect(nav.getByRole('link', { name: '个股分析' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: '行情报价' })).not.toHaveAttribute('aria-current', 'page');
});

test('phones reach the community from Market while keeping the five-item bottom bar', async ({ page, request, appUrl }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await authenticatePage(page, request, appUrl);
  await useFixedMarket(page);
  const nav = page.getByRole('navigation', { name: '主导航' });
  await page.goto(appUrl + '/terminal/');
  const market = nav.getByRole('link', { name: '市场概览' });
  await market.click();
  await page.locator('.market-head').getByRole('link', { name: '社区', exact: true }).click({ timeout: 3500 });
  await expect(page).toHaveURL(/\/community\/$/);
  await expect(nav.locator('a:visible')).toHaveCount(5);
  await expect(market).toHaveAttribute('data-section-current', '');
  await page.locator('#user-back-btn').click();
  await expect(page).toHaveURL(/\/market\/$/);
});

test('phone navigation fits every entry and indicator settings stay usable', async ({ page, request, appUrl }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await authenticatePage(page, request, appUrl);
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await expect(page.locator('.terminal-status')).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: '主导航' });
  await expect(nav).toBeHidden();
  await expect(page.locator('#stock-buy')).toBeVisible();
  await page.locator('#stock-back').click();
  await expect(nav).toBeVisible();
  for (const target of await nav.locator('a:visible, button:visible').all()) {
    await expect(target).toBeInViewport({ ratio: 1 });
    await expect.poll(() => target.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), await target.innerText()).toBe(true);
  }
  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await page.locator('#spd-open').click();
  await expect(page.locator('#spd-detail')).toBeVisible();
  await expect(page.locator('#spd-ok')).toBeInViewport({ ratio: 1 });
  await page.locator('#spd-cancel').click();
  await expect(page.locator('#spd')).toBeHidden();
});
