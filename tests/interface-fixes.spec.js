const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

test.use({ sinaBoards: { sh_a: {
  sort: 'turnoverratio',
  rows: [
    { code: '603880', symbol: 'sh603880', name: '样本一', trade: 10, turnoverratio: '5.8' },
    { code: '603881', symbol: 'sh603881', name: '样本二', trade: 10, turnoverratio: '2.5' },
    { code: '603882', symbol: 'sh603882', name: '样本三', trade: 10, turnoverratio: '0' },
    { code: '603883', symbol: 'sh603883', name: '缺失样本', trade: 10, turnoverratio: null },
  ],
}, kcb: { sort: 'changepercent', rows: [
  { code: '688890', symbol: 'sh688890', name: '科创样本一', trade: 10, changepercent: '10' },
  { code: '688891', symbol: 'sh688891', name: '科创样本二', trade: 10, changepercent: '8' },
  { code: '688892', symbol: 'sh688892', name: '科创样本三', trade: 10, changepercent: '6' },
] } } });

test('the turnover fallback pages by actual turnover and keeps zero distinct from missing data', async ({ request, appUrl }) => {
  const fetchPage = async pn => (await request.get(appUrl + '/api/list?' + new URLSearchParams({
    fs: 'm:1+t:2', fid: 'f8', pn, pz: 2,
  }))).json();
  const first = await fetchPage(1);
  expect(first).toMatchObject({ code: 0, source: 'sina', total: 3, partial: true, nextPage: 2 });
  expect(first.list.map(row => row.f8)).toEqual([5.8, 2.5]);
  const second = await fetchPage(2);
  expect(second).toMatchObject({ code: 0, total: 3, nextPage: null });
  expect(second.list.map(row => row.f8)).toEqual([0]);
});

test('Sina price rankings expose the second page when Tencent is unavailable', async ({ request, appUrl }) => {
  const list = async pn => (await request.get(appUrl + '/api/list?' + new URLSearchParams({
    fs: 'm:1+t:23', fid: 'f3', pn, pz: 2,
  }))).json();
  const first = await list(1);
  expect(first).toMatchObject({ code: 0, source: 'sina', total: 3, partial: true, nextPage: 2 });
  expect(first.list.map(row => row.f12)).toEqual(['688890', '688891']);
  const second = await list(2);
  expect(second).toMatchObject({ code: 0, source: 'sina', total: 3, partial: true, nextPage: null });
  expect(second.list.map(row => row.f12)).toEqual(['688892']);
});

test('compact quotes retain zero and populated turnover amounts', async ({ browser, request, appUrl }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await useFixedMarket(page);
    await authenticatePage(page, request, appUrl);
    const list = [0, 68000000].map((f6, i) => ({
      f12: String(600000 + i), f13: 1, f14: '样本' + i, f2: 10, f3: 0, f6,
    }));
    await page.route('**/api/list?*', route => route.fulfill({ json: {
      code: 0, list, total: 2, pagination: { source: 'eastmoney', complete: true, nextPage: null },
    } }));
    await page.goto(appUrl + '/terminal/');
    await expect(page.locator('#qb-table tr[data-secid="1.600000"] td:visible').last()).toHaveText('0');
    await expect(page.locator('#qb-table tr[data-secid="1.600001"] td:visible').last()).toHaveText('6800.00万');
    await expect(page.locator('#main-nav a:visible')).toHaveCount(5);
  } finally {
    await context.close();
  }
});

test('quote keyboard focus survives live updates, row actions and returning from a stock', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0, total: 1, list: [{ f12: '600519', f13: 1, f14: '贵州茅台', f2: 10 }],
  } }));
  await page.goto(appUrl + '/terminal/');
  const row = page.locator('#qb-table tr[data-secid="1.600519"]');
  const link = row.getByRole('link', { name: '贵州茅台' });
  const actions = row.getByRole('button', { name: '贵州茅台的操作' });
  const sort = page.locator('#qb-table th[data-sort="price"]');
  await sort.getByRole('button').press('Enter');
  await expect(sort).toHaveAttribute('aria-sort', 'descending');
  await expect(sort.getByRole('button')).toBeFocused();
  await link.focus();
  await page.evaluate(() => QuoteBoard.patchVisibleRows(['1.600519'], QuoteBoard._vbData.map));
  await expect(link).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(actions).toBeFocused();
  await page.keyboard.press('Enter');
  const menu = page.locator('#qb-menu');
  await expect(menu.getByRole('button', { name: '打开', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(actions).toBeFocused();
  await link.press('Enter');
  await expect(page.locator('#stock-back')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(link).toBeFocused();
});

test('phone rankings can retry and continue a partial provider page', async ({ page, request, appUrl }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  let attempts = 0;
  await page.route('**/api/list?*', route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('fid') !== 'f3') return route.fallback();
    const second = query.get('pn') === '2';
    if (second && ++attempts === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: {
      code: 0, total: 2, source: 'sina', partial: true, nextPage: second ? null : 2,
      list: [{ f12: second ? '600001' : '600000', f13: 1, f14: second ? '次页样本' : '首位样本',
        f2: 10, f3: second ? 4 : 5 }],
    } });
  });
  await page.goto(appUrl + '/terminal/');
  await page.getByRole('button', { name: '个股排行榜', exact: true }).click();
  const more = page.getByRole('button', { name: '加载更多榜单' });
  await expect(page.locator('#rank-status')).toContainText('新浪 · 部分覆盖');
  await more.click();
  await page.getByRole('button', { name: '重试加载榜单' }).click();
  await expect(page.getByRole('link', { name: '次页样本' })).toBeVisible();
  await expect(page.locator('#rank-status')).toContainText('已显示 2 只');
  await expect(more).toBeHidden();
  expect(attempts).toBe(2);
});

test('the stock chart has a tappable area in a short landscape viewport', async ({ page, request, appUrl }) => {
  await page.setViewportSize({ width: 820, height: 400 });
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/terminal/?secid=1.600519');
  await expect(page.locator('#chart-stage')).toBeInViewport({ ratio: 0.5 });
});

test('the classic profile address opens the working profile form', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('profile-fixture').digest('hex');
  const result = await (await request.post(appUrl + '/api/user/register', { data: { user: 'classic_profile_fix', hash } })).json();
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), result.token);
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=profile');
  await expect(page.getByRole('button', { name: '保存资料' })).toBeVisible();
});

test('a failed quote and order book cannot show the previous security', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.route('**/api/quote?*', route => route.fulfill({ json: route.request().url().includes('600519')
    ? { code: 0, data: { f43: 1588, f58: '贵州茅台' } } : { code: 1 } }));
  let recovered = false;
  await page.route('**/api/orderbook?*', route => {
    const isMoutai = route.request().url().includes('600519');
    return route.fulfill({ json: isMoutai
      ? { code: 0, data: { f43: 1588, f58: '贵州茅台', f60: 1500 } }
      : recovered ? { code: 0, data: { f43: 11, f58: '浦发银行', f60: 10 } } : { code: 1 } });
  });
  await page.goto(appUrl + '/terminal/?secid=1.600519');
  await expect(page.locator('#orderbook')).toContainText('贵州茅台');
  await page.evaluate(() => App.selectSymbol('1.600000', '浦发银行'));
  await expect(page.locator('#symbol-head')).toContainText('浦发银行');
  await expect(page.locator('#orderbook')).toContainText('盘口暂不可用');
  await expect(page.locator('#orderbook')).not.toContainText('1588');
  recovered = true;
  await page.getByRole('button', { name: '重试盘口' }).click();
  await expect(page.locator('#orderbook')).toContainText('浦发银行');
});

test('a poll cannot invalidate a pending order book response for the same stock', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/terminal/?secid=1.600519');
  await expect(page.locator('#orderbook')).toContainText('盘口暂不可用');
  let calls = 0;
  let releaseFirst, releaseSecond;
  const first = new Promise(resolve => { releaseFirst = resolve; });
  const second = new Promise(resolve => { releaseSecond = resolve; });
  await page.route('**/api/orderbook?*', async route => {
    const call = ++calls;
    await (call === 1 ? first : second);
    await route.fulfill({ json: { code: 0, data: { f43: 1588, f60: 1500, f58: '贵州茅台' } } }).catch(() => {});
  });
  try {
    await page.getByRole('button', { name: '重试盘口' }).click();
    await expect.poll(() => calls).toBe(1);
    await page.evaluate(() => { void App.refreshOrderbook(); });
    releaseFirst();
    await expect(page.locator('#orderbook')).toContainText('1588.00', { timeout: 2500 });
    expect(calls).toBe(1);
  } finally {
    releaseFirst();
    releaseSecond();
  }
});

test('the trade entry requires login before exposing account values', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=trade');
  await expect(page.locator('#panel-login')).toBeVisible();
  await expect(page.locator('#acc-total')).toBeHidden();
});
test('a pending or missing previous close cannot bypass order validation', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('limit-regression').digest('hex');
  const account = await (await request.post(appUrl + '/api/user/register', {
    data: { user: 'limit_regression', hash },
  })).json();
  expect(account.code).toBe(0);
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), account.token);
  await useFixedMarket(page);
  let releaseBook;
  const pendingBook = new Promise(resolve => { releaseBook = resolve; });
  let hasPreviousClose = false;
  await page.route('**/api/orderbook?*', async route => {
    await pendingBook;
    await route.fulfill({ json: { code: 0, data: { f43: 10, f39: 10, f60: '-' } } }).catch(() => {});
  });
  await page.route('**/api/quote?*', route => route.fulfill({ json: { code: 0, data: {
    f43: 10, f60: hasPreviousClose ? 10 : null,
  } } }));
  try {
    await page.goto(appUrl + '/terminal/?secid=1.600519');
    await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
    await page.locator('#stock-buy').click();
    const price = page.locator('#modal-price');
    const confirm = page.locator('#modal-confirm');
    await price.fill('20');
    await expect(confirm).toBeDisabled({ timeout: 1500 });
    releaseBook();
    const retry = page.getByRole('button', { name: '重试涨跌停' });
    await expect(retry).toBeVisible();
    await expect(confirm).toBeDisabled();
    hasPreviousClose = true;
    await retry.click();
    await expect(page.locator('#modal-limits')).toContainText('上限 11.00 / 下限 9.00');
    await expect(price).toHaveValue('20');
    await confirm.click();
    await expect(page.locator('#modal-msg')).toContainText('超出涨跌停');
    const result = await (await request.post(appUrl + '/api/trade/getstate', {
      data: { token: account.token, versioned: true },
    })).json();
    expect(result.state?.pending ?? []).toHaveLength(0);
  } finally {
    releaseBook();
  }
});

test('order feedback reflects server writes and failed reorders preserve the original', async ({ page, request, appUrl }) => {
  const user = 'interface_order';
  const hash = createHash('sha256').update('only-for-regression').digest('hex');
  const account = await (await request.post(appUrl + '/api/user/register', { data: { user, hash } })).json();
  expect(account.code).toBe(0);
  const getState = async () => (await (await request.post(appUrl + '/api/trade/getstate', {
    data: { token: account.token, versioned: true },
  })).json()).state;
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), account.token);
  await useFixedMarket(page);
  await page.route('**/api/orderbook?*', route => route.fulfill({ json: {
    code: 0, data: { f43: 10, f39: 10, f19: 10, f60: 10 },
  } }));
  let fail = true;
  await page.route('**/api/trade/state', route => fail ? route.fulfill({ status: 503, json: { code: 1 } }) : route.fallback());
  await page.goto(appUrl + '/terminal/?secid=1.600519');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await page.locator('#stock-buy').click();
  const price = page.locator('#modal-price');
  const confirm = page.locator('#modal-confirm');
  const status = page.locator('#modal-msg');
  await expect(price).toHaveValue('10');
  await price.fill('20');
  await confirm.click();
  await expect(status).toContainText('超出涨跌停');
  await price.fill('10');
  await confirm.click();
  await expect(status).toContainText('未确认');
  expect((await getState())?.pending || []).toHaveLength(0);
  fail = false;
  await confirm.click();
  await expect(status).toContainText('委托已提交');
  const original = (await getState()).pending[0];
  await page.goto(appUrl + '/terminal/?view=user&panel=orders');
  await page.getByRole('button', { name: '重新委托' }).click();
  await expect(price).toHaveValue('10');
  await price.fill('0');
  await confirm.click();
  await expect(status).toContainText('委托价格无效');
  expect((await getState()).pending[0].id).toBe(original.id);
  await price.fill('9.5');
  await confirm.click();
  await expect(status).toContainText('委托已提交');
  const updated = await getState();
  expect(updated.pending.map(order => order.price)).toEqual([9.5]);
  expect(updated.orders).toEqual(expect.arrayContaining([expect.objectContaining({ orderId: original.id, status: '已撤单' })]));
});
