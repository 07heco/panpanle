const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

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

test('market overview can leave for quotes without hiding the application', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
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

test('a delayed orderbook preserves the manually entered price', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  await page.route('**/api/orderbook?*', async route => {
    await delay;
    await route.fulfill({ json: orderbook }).catch(() => {});
  });
  try {
    await page.goto(appUrl + '/terminal/?secid=1.600519');
    await page.locator('#stock-buy').click();
    const price = page.getByLabel('价格', { exact: true });
    await expect(price).toBeVisible();
    await price.fill('9.70');
    release();
    await expect(page.locator('#modal-book')).toContainText('卖1');
    await expect(price).toHaveValue('9.70', { timeout: 2000 });
  } finally {
    release();
  }
});
test('empty stock history clears the previous chart', async ({ page, request, appUrl }) => {
  await historyFixture(page);
  await authenticatePage(page, request, appUrl);
  await page.route('**/api/hist/stock?*', route => {
    const code = new URL(route.request().url()).searchParams.get('code');
    return route.fulfill({ json: {
      code, name: '浦发银行', rows: code === '600000' ? [{ d: day, c: 10, v: 100 }] : [],
    } });
  });
  await page.goto(appUrl + '/history/');
  const input = page.getByLabel('个股代码或名称');
  const chart = page.locator('#hh-chart');
  const drawn = () => chart.evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some(value => value !== 0);
  });
  await input.fill('600000');
  await input.press('Enter');
  await expect(page.locator('#hh-stock-info')).toContainText('浦发银行');
  expect(await drawn()).toBe(true);
  await input.fill('000002');
  await input.press('Enter');
  await expect(page.locator('#hh-stock-info')).toContainText('无数据');
  expect(await drawn()).toBe(false);
});

test('a failed daily history query clears the previous trading day', async ({ page, request, appUrl }) => {
  const previous = '2026-11-26';
  await historyFixture(page, [previous, day]);
  await authenticatePage(page, request, appUrl);
  await page.route('**/api/hist/day?*', route => route.fulfill({ json:
    new URL(route.request().url()).searchParams.get('date') === previous
      ? { error: '历史服务暂不可用' }
      : { date: day, sort: 'amt', dir: 'desc', total: 1, rows: [{ code: '600519', name: '贵州茅台', c: 100 }] },
  }));
  await page.goto(appUrl + '/history/');
  const row = page.locator('#hh-table tbody tr[data-code]');
  await expect(row).toContainText('贵州茅台');
  await page.locator('#hh-prev').click();
  await expect(page.locator('#hh-date')).toHaveValue(previous);
  await expect(page.locator('#hh-info')).toHaveText('历史服务暂不可用');
  await expect(row).toHaveCount(0, { timeout: 2000 });
});

async function quoteFixture(page, count) {
  await useFixedMarket(page);
  const list = Array.from({ length: count }, (_, index) => ({
    f12: String(600000 + index), f13: 1, f14: '测试股票' + index, f2: 10 + index, f3: 1, f6: 100000,
  }));
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0, total: list.length, list, pagination: { source: 'eastmoney', nextPage: null, complete: true },
  } }));
}

test('phone users can read complete quote columns after horizontal scrolling', async ({ browser, request, appUrl }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await quoteFixture(page, 4);
    await authenticatePage(page, request, appUrl);
    await page.goto(appUrl + '/terminal/');
    await expect(page.locator('#qb-table tr[data-secid]').first()).toBeVisible();
    await page.locator('#qb-fields').tap();
    const wrap = page.locator('#qb-wrap');
    await wrap.evaluate(element => { element.scrollLeft = 480; });
    const uncovered = await wrap.evaluate(element => {
      const box = element.getBoundingClientRect();
      const y = element.querySelector('thead').getBoundingClientRect().top + 12;
      const names = new Set();
      for (let x = box.left + 12; x < box.right - 12; x += 12) {
        const header = document.elementFromPoint(x, y)?.closest('#qb-table th');
        if (header && !['code', 'name', 'price', 'pct'].includes(header.dataset.sort)) names.add(header.textContent);
      }
      return [...names];
    });
    expect(uncovered.length).toBeGreaterThanOrEqual(2);
  } finally {
    await context.close();
  }
});

test('returning from a stock restores quote sorting and scroll position', async ({ page, request, appUrl }) => {
  await quoteFixture(page, 100);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/terminal/');
  await expect(page.locator('#qb-table tr[data-secid]').first()).toBeVisible();
  const wrap = page.locator('#qb-wrap');
  const sort = page.locator('#qb-table th[data-sort=price]');
  await sort.click();
  await wrap.evaluate(element => { element.scrollTop = 760; });
  const row = page.locator('#qb-table tr[data-secid="1.600071"] [class~="wl-name-cell"]');
  await expect(row).toBeInViewport();
  const top = await wrap.evaluate(element => element.scrollTop);
  await row.click();
  await page.locator('#stock-back').click();
  await expect(sort).toHaveClass(/qb-sorted/, { timeout: 3000 });
  await expect.poll(() => wrap.evaluate(element => element.scrollTop)).toBe(top);
});

test('browser back and forward restore the selected main navigation views', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/market/');
  const nav = page.locator('#main-nav');
  await nav.getByRole('link', { name: '数据中心' }).click();
  await expect(page.locator('#dc-date-label')).not.toHaveText('--');
  await nav.getByRole('link', { name: '我的账户' }).click();
  await expect(page.locator('#panel-account')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#offline-view')).toBeVisible({ timeout: 3500 });
  await page.goForward();
  await expect(page.locator('#panel-account')).toBeVisible();
  await page.reload();
  await expect(page.locator('#panel-account')).toBeVisible();
});

test('community sign-in and its return button preserve the selected stock', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  const stockCommunity = appUrl + '/community/?secid=1.600519';
  await page.goto(stockCommunity);
  await expect(page).toHaveURL(/\/account\/\?panel=login&returnTo=/);
  await expect(page.locator('#panel-login')).toBeVisible();
  await signIn(page, request, appUrl, 'bugfix_community');
  await expect(page).toHaveURL(stockCommunity);
  await expect(page.getByRole('button', { name: '个股社区', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('the trading page can start a buy by choosing a stock', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await page.route('**/api/search?*', route => route.fulfill({ json: {
    code: 0, list: [{ secid: '1.600519', name: '贵州茅台' }],
  } }));
  await page.route('**/api/orderbook?*', route => route.fulfill({ json: orderbook }));
  await page.goto(appUrl + '/account/');
  await signIn(page, request, appUrl, 'bugfix_choose_stock');
  await expect(page.locator('#panel-account')).toBeVisible();
  await page.getByRole('link', { name: '模拟交易' }).click();
  await page.locator('#btn-buy').click();
  const code = page.locator('#modal-code');
  await expect(code).toBeVisible({ timeout: 3500 });
  await expect(page.locator('#modal-confirm')).toBeDisabled();
  await code.fill('600519');
  await page.locator('#modal-code-list').getByRole('button', { name: '600519 贵州茅台' }).press('Enter');
  await expect(page.locator('#modal-symbol')).toContainText('600519');
  await expect(page.getByLabel('价格', { exact: true })).toHaveValue('10');
  await expect(page.locator('#modal-confirm')).toBeEnabled();
  await expect(page.getByLabel('价格', { exact: true })).toBeFocused({ timeout: 1500 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '买入' })).toBeHidden();
  await expect(page.locator('#btn-buy')).toBeFocused();
});
test('a slow stock history response cannot replace the most recent query', async ({ page, request, appUrl }) => {
  await historyFixture(page);
  await authenticatePage(page, request, appUrl);
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  await page.route('**/api/hist/stock?*', async route => {
    const code = new URL(route.request().url()).searchParams.get('code');
    if (code === '600519') await delay;
    await route.fulfill({ json: {
      code, name: code === '600519' ? '贵州茅台' : '浦发银行', rows: [{ d: day, c: 10, v: 100 }],
    } }).catch(() => {});
  });
  try {
    await page.goto(appUrl + '/history/');
    const input = page.getByLabel('个股代码或名称');
    const status = page.locator('#hh-stock-info');
    await input.fill('600519');
    const oldRequest = page.waitForRequest('**/api/hist/stock?code=600519*');
    await input.press('Enter');
    await oldRequest;
    await input.fill('600000');
    await input.press('Enter');
    await expect(status).toContainText('浦发银行');
    const oldResponse = page.waitForResponse('**/api/hist/stock?code=600519*');
    release();
    await (await oldResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(status).toContainText('浦发银行', { timeout: 2000 });
  } finally {
    release();
  }
});
