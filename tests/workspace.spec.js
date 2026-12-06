const { test, expect, useFixedMarket, authenticatePage, candles } = require('./fixtures');

for (const mode of ['24h', '3h', 'off']) test(`login form applies ${mode} retention to registration and login`, async ({ page, context, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/account/');
  const group = page.getByRole('group', { name: '保持在线时间', exact: true });
  await expect(group.getByRole('radio')).toHaveCount(3);
  await group.locator(`input[value="${mode}"]`).check();
  const user = '登录时长_' + mode;
  await page.locator('#login-user').fill(user);
  await page.locator('#login-pwd').fill('retention-password');
  await page.locator('#register-submit').click();
  await expect(page.locator('#panel-account')).toBeVisible();
  const checkStorage = async () => {
    const saved = await page.evaluate(() => ({ pref: localStorage.getItem('tdx_keepalive'), token: !!localStorage.getItem('tdx_token'), temporary: !!sessionStorage.getItem('tdx_token'), remaining: Number(localStorage.getItem('tdx_session_exp')) - Date.now() }));
    expect(saved.pref).toBe(mode);
    expect(saved.token).toBe(mode !== 'off');
    expect(saved.temporary).toBe(mode === 'off');
    if (mode !== 'off') expect(saved.remaining).toBeGreaterThan((mode === '3h' ? 3 : 24) * 3600000 - 15000);
  };
  await checkStorage();
  await page.reload();
  await expect(page.locator('#panel-account')).toBeVisible();
  await checkStorage();
  const other = await context.newPage();
  await useFixedMarket(other);
  await other.goto(appUrl + '/account/');
  await expect(other.locator(mode === 'off' ? '#panel-login' : '#panel-account')).toBeVisible();
  await other.close();
  await page.locator('#ah-logout').click();
  await expect(group.locator(`input[value="${mode}"]`)).toBeChecked();
  await page.locator('#login-pwd').fill('retention-password');
  await page.locator('#login-submit').click();
  await expect(page.locator('#panel-account')).toBeVisible();
  await checkStorage();
});

test('account registers, restores an existing snapshot and shares the classic session', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/account/');
  await page.getByRole('textbox', { name: '账号', exact: true }).fill('vue_account');
  await page.locator('input[autocomplete="current-password"]').fill('temp-only-pass');
  await page.getByRole('button', { name: '免费注册新账号', exact: true }).click();
  await expect(page.locator('#panel-account')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('tdx_token'));
  const result = await request.post(appUrl + '/api/trade/state', { data: {
    token, state: { cash: 10025, positions: { '1.600000': { name: '示例股', shares: 100, mktValue: 1800 } }, orders: [], trades: [], equity: [] },
  } });
  expect(await result.json()).toEqual({ code: 0 });
  await page.reload();
  await expect.poll(() => page.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(10025);
  await page.locator('#ah-hold').click();
  await expect(page.getByRole('cell', { name: '示例股' })).toBeVisible();
  await page.goto(appUrl + '/terminal/?view=user');
  await expect(page.locator('#user-session')).toContainText('vue_account');
  await expect.poll(() => page.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(10025);
});

test('account retention modes share the session across pages and expire on schedule', async ({ page, context, appUrl }) => {
  await useFixedMarket(page);
  await page.clock.install();
  await page.goto(appUrl + '/account/');
  await page.locator('#login-user').fill('retention_user');
  await page.locator('#login-pwd').fill('temp-only-password');
  await page.locator('#register-submit').click();
  await expect(page.locator('#user-session')).toContainText('retention_user');

  const choose = async mode => {
    await page.locator('[data-act="keepalive"]').click();
    await page.locator('#ka-modal [data-v="' + mode + '"]').click();
    await expect(page.locator('#ka-modal')).toBeHidden();
  };
  const duration = () => page.evaluate(() => Number(localStorage.getItem('tdx_session_exp')) - Date.now());
  const pref = () => page.evaluate(() => localStorage.getItem('tdx_keepalive'));
  await choose('24h');
  expect(await duration()).toBeGreaterThan(24 * 3600000 - 10000);
  await choose('off');
  expect(await pref()).toBe('off');
  expect(await page.evaluate(() => [Boolean(sessionStorage.getItem('tdx_token')), localStorage.getItem('tdx_token')])).toEqual([true, null]);
  await page.reload();
  await expect(page.locator('#user-session')).toContainText('retention_user');
  const other = await context.newPage();
  try {
    await useFixedMarket(other);
    await other.goto(appUrl + '/account/');
    await expect(other.locator('#panel-login')).toBeVisible();
  } finally {
    await other.close();
  }

  await page.getByRole('link', { name: '用户资料' }).click();
  await page.getByLabel('昵称').fill('留存测试');
  await page.getByRole('button', { name: '保存资料' }).click();
  await expect(page.getByText('个人资料已保存')).toBeVisible();
  await page.locator('#user-back-btn').click();
  await choose('3h');
  expect(await duration()).toBeGreaterThan(3 * 3600000 - 10000);
  await page.clock.fastForward(3 * 3600000 + 1000);
  await expect(page.locator('#panel-login')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tdx_token'))).toBeNull();
});
test('combined history handles an offline service and supports day and stock queries after a retry', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/history/');
  await expect(page.locator('#offline-view')).toBeHidden();
  await expect(page.locator('#hh-status')).toBeVisible();
  // The real proxy is exercised with upstream networking disabled by the fixture.
  await expect(page.getByRole('alert')).toContainText('历史服务未响应');
  const dates = ['2026-11-26', '2026-11-27'];
  let dayFilters;
  await page.route('**/api/hist/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    const day = searchParams.get('date');
    if (pathname === '/api/hist/day') {
      dayFilters = [searchParams.get('min_chg'), searchParams.get('min_amt')];
    }
    const responses = {
      '/api/hist/meta': { dates, first: dates[0], last: dates[1] },
      '/api/hist/inds': { inds: ['测试行业'] },
      '/api/hist/day': { date: day, total: 1, rows: [{ code: '600000', name: '示例股份', ind: '测试行业', c: 21, amt: 500 }] },
      '/api/hist/stock': { name: '示例股份', rows: [{ d: dates[0], c: 20, v: 50 }, { d: dates[1], c: 21, v: 80 }] },
    };
    await route.fulfill({ json: responses[pathname] || {} });
  });
  await page.getByRole('button', { name: '重试连接' }).click();
  await expect(page.getByRole('link', { name: '示例股份' })).toHaveAttribute('href', /terminal.*secid=1\.600000/);
  const minimumChange = page.getByLabel('最低涨跌幅');
  const minimumAmount = page.getByLabel('最低成交额');
  const query = page.getByRole('button', { name: '查询', exact: true });
  await minimumChange.fill('0');
  await minimumAmount.fill('0');
  await query.click();
  await expect.poll(() => dayFilters).toEqual(['0', '0']);
  await minimumChange.clear();
  await minimumAmount.clear();
  await query.click();
  await expect.poll(() => dayFilters).toEqual([null, null]);
  await page.getByRole('button', { name: /前一交易日/ }).click();
  await expect(page.locator('#hh-date')).toHaveValue('2026-11-26');
  await expect(page).toHaveURL(/date=2026-11-26/);
  await page.reload();
  await expect(page.locator('#hh-date')).toHaveValue('2026-11-26');
  await page.getByLabel('个股代码或名称').fill('600000');
  await page.getByRole('button', { name: '看走势' }).click();
  await expect(page.getByText(/区间收益 5\.0%/)).toBeVisible();
});

const ids = Array.from({ length: 5200 }, (_, index) => '1.' + (600000 + index));
const sampleRows = Object.fromEntries(ids.map((id, index) => [
  id, { code: id.slice(2), name: '示例 ' + index, price: 10 + index / 100, pct: index / 100 },
]));

async function marketFixtures(page) {
  await useFixedMarket(page);
  await page.route('**/api/qb-snapshot', route => route.fulfill({
    json: { code: 0, fresh: true, complete: true, total: ids.length, secids: ids, rows: sampleRows },
  }));
}

test('Vue terminal reuses virtual scroll and existing watchlist and chart settings on desktop', async ({ page, request, appUrl }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const token = await authenticatePage(page, request, appUrl);
  const boards = [{ id: 'default', name: '自选股', stocks: [{ s: '1.600000', n: '旧自选' }] }];
  expect(await (await request.post(appUrl + '/api/watchlist/state', { data: { token, revision: 0, boards } })).json())
    .toMatchObject({ code: 0 });
  await marketFixtures(page);
  await page.addInitScript(() => {
    localStorage.setItem('tdx_drawings_map', JSON.stringify({
      '1.600000': { priceLine: [{ name: 'priceLine', points: [{ timestamp: 1795392000000, value: 20 }] }] },
    }));
  });
  await page.goto(appUrl + '/terminal/');
  const rows = page.locator('#qb-vb-body tr[data-secid]');
  await expect(rows.first()).toBeVisible();
  const summary = page.getByRole('complementary', { name: '证券摘要' });
  await expect(summary).toBeVisible();
  const toolbar = await page.locator('#qb-groups').boundingBox();
  const summaryBox = await summary.boundingBox();
  expect(summaryBox.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height - 1);
  await rows.nth(1).locator('td').nth(1).hover();
  await expect(summary).toContainText(await rows.nth(1).getAttribute('data-name'));
  expect(await rows.count()).toBeLessThan(100);
  await page.locator('#qb-table th[data-sort="price"]').click();
  await expect(rows.first()).toHaveAttribute('data-secid', ids.at(-1));
  const fixedPosition = await rows.first().locator('td').first().evaluate(el => getComputedStyle(el).position);
  expect(fixedPosition).toBe('sticky');
  await page.locator('#qb-wrap').evaluate(el => { el.scrollTop = 8500; el.dispatchEvent(new Event('scroll')); });
  await expect(rows.first()).not.toHaveAttribute('data-secid', ids.at(-1));

  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await expect.poll(() => page.evaluate(() => typeof ChartMod !== 'undefined' && ChartMod.lastKline?.length)).toBe(candles.length);
  await expect(page.locator('#watchlist-table')).toContainText('旧自选');
  await expect.poll(() => page.evaluate(() => ChartMod.overlayInstances().filter(overlay => overlay.name === 'priceLine').length)).toBe(1);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#kb-crosshair-box')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test.describe('phone viewport', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('wide quotes page through light data and open a stock by touch', async ({ page, request, appUrl }) => {
    await useFixedMarket(page);
    await authenticatePage(page, request, appUrl);
    let snapshots = 0;
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/qb-snapshot') snapshots++;
    });
    await page.route('**/api/list?**', route => {
      const number = Number(new URL(route.request().url()).searchParams.get('pn') || 1);
      const list = ids.slice((number - 1) * 100, number * 100).map(secid => {
        const stock = sampleRows[secid];
        return { f12: stock.code, f13: 1, f14: stock.name, f2: stock.price, f3: stock.pct };
      });
      return route.fulfill({ json: { code: 0, total: ids.length, list } });
    });
    await page.goto(appUrl + '/terminal/');
    const table = page.locator('#qb-table');
    await expect(table.locator('thead th[data-sort="amount"]')).toBeAttached();
    await expect(page.getByRole('button', { name: /已显示 100 只/ })).toBeVisible();
    await page.getByRole('button', { name: /加载更多/ }).tap();
    await expect(page.getByRole('button', { name: /已显示 200 只/ })).toBeVisible();
    expect(snapshots).toBe(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(table.locator('thead th[data-sort="amount"]')).toBeVisible();
    await expect(table.locator('thead th[data-sort="bid1"]')).toBeHidden();
    await page.getByRole('button', { name: '完整字段', exact: true }).tap();
    await expect(table.locator('thead th[data-sort="bid1"]')).toBeVisible();
    await page.getByRole('button', { name: '收起字段', exact: true }).tap();
    await table.locator('tbody tr[data-secid] .quote-stock-link').first().tap();
    await expect(page.locator('#chart-stage')).toBeVisible();
    await expect.poll(() => page.evaluate(() => ChartMod.lastKline?.length)).toBe(candles.length);
    await expect.poll(() => page.evaluate(() => QuoteBoard._liveTimer)).toBeNull();
  });

  test('phone can switch chart periods and tap back to the quote list', async ({ page, request, appUrl }) => {
    await useFixedMarket(page);
    await authenticatePage(page, request, appUrl);
    await page.route('**/api/list?*', route => route.fulfill({ json: {
      code: 0, total: 1, pagination: { source: 'eastmoney', nextPage: null, complete: true },
      list: [{ f12: '600519', f13: 1, f14: '贵州茅台', f2: 1500, f3: 1 }],
    } }));
    await page.goto(appUrl + '/terminal/');
    const stock = page.getByRole('link', { name: '贵州茅台', exact: true });
    await stock.tap();
    await expect(page.locator('#chart-stage')).toBeVisible();
    await page.locator('#period-tabs [data-klt="102"]').tap({ timeout: 4000 });
    await expect(page.locator('#period-tabs [data-klt="102"]')).toHaveClass(/active/);
    await page.locator('#stock-back').tap({ timeout: 4000 });
    await expect(stock).toBeVisible();
    await expect(page.locator('#err-banner').filter({ hasText: 'ResizeObserver' })).toHaveCount(0);
  });

  test('sector drill-down uses the wide table and refreshes basic fields', async ({ page, request, appUrl }) => {
    await useFixedMarket(page);
    await authenticatePage(page, request, appUrl);
    await page.route('**/api/sectors?**', route => route.fulfill({
      json: { code: 0, list: [{ code: 'BK1001', name: '测试板块', pct: 1.3, count: 1 }] },
    }));
    await page.route('**/api/sector-stocks?**', route => route.fulfill({
      json: { code: 0, cachedAge: 180, list: [{ code: '600000', symbol: 'sh600000', name: '板块个股' }] },
    }));
    await page.route('**/api/ulist?**', route => route.fulfill({
      json: { code: 0, list: [{ f12: '600000', f13: 1, f14: '板块个股', f2: 18, f3: 2 }] },
    }));
    await page.goto(appUrl + '/terminal/');
    await page.getByRole('button', { name: '板块', exact: true }).tap();
    await page.getByRole('cell', { name: '测试板块', exact: true }).tap();
    const table = page.locator('#qb-table');
    await expect(table.locator('thead th[data-sort="amount"]')).toBeAttached();
    await expect(table.getByRole('cell', { name: '18.00', exact: true })).toBeVisible();
    await table.getByRole('link', { name: '板块个股', exact: true }).tap();
    await expect(page.locator('#chart-stage')).toBeVisible();
  });
});

test('a delayed K-line period cannot overwrite the newer period', async ({ page, request, appUrl }) => {
  await marketFixtures(page);
  await authenticatePage(page, request, appUrl);
  let release;
  let requested;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { requested = resolve; });
  await page.route('**/api/kline?**', async route => {
    const period = new URL(route.request().url()).searchParams.get('klt');
    if (period === '102') {
      requested();
      await gate;
      await route.fulfill({ json: { code: 0, list: candles.slice(0, 2) } });
    } else {
      await route.fulfill({ json: { code: 0, list: candles } });
    }
  });
  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await expect.poll(() => page.evaluate(() => typeof ChartMod !== 'undefined' && ChartMod.lastKline?.length)).toBe(candles.length);
  await page.locator('#period-tabs button[data-klt="102"]').click();
  await waiting;
  await page.locator('#period-tabs button[data-klt="101"]').click();
  const oldResponse = page.waitForResponse(res => new URL(res.url()).searchParams.get('klt') === '102');
  release();
  await oldResponse;
  await expect.poll(() => page.evaluate(() => [ChartMod.klt, ChartMod.lastKline?.length])).toEqual(['101', candles.length]);
});
