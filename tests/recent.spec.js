const { test, expect, useFixedMarket } = require('./fixtures');

async function register(request, appUrl, user) {
  const response = await request.post(appUrl + '/api/user/register', { data: { user, hash: 'a'.repeat(64) } });
  const body = await response.json();
  expect(body.code).toBe(0);
  return body.token;
}

test('recent browsing is isolated, bounded, deduplicated and excludes indexes', async ({ request, appUrl }) => {
  const token = await register(request, appUrl, 'recent_user_a');
  const other = await register(request, appUrl, 'recent_user_b');
  const add = async (session, secid, name) => (await request.post(appUrl + '/api/recent/add', { data: { token: session, secid, name } })).json();
  const get = async session => (await request.post(appUrl + '/api/recent/get', { data: { token: session } })).json();

  for (let i = 0; i < 101; i++) await expect(add(token, `0.${String(100000 + i).padStart(6, '0')}`, `股票${i}`)).resolves.toMatchObject({ code: 0 });
  await add(token, '1.000001', '上证指数');
  await add(token, '0.100050', '股票50');

  const list = await get(token);
  expect(list.code).toBe(0);
  expect(list.list).toHaveLength(100);
  expect(list.list[0]).toMatchObject({ s: '0.100050', n: '股票50' });
  expect(list.list.some(item => item.s === '1.000001')).toBe(false);

  const isolated = await get(other);
  expect(isolated).toEqual({ code: 0, list: [] });
  const deleted = await (await request.post(appUrl + '/api/recent/del', { data: { token, secid: '0.100050' } })).json();
  expect(deleted.list.some(item => item.s === '0.100050')).toBe(false);
});

test('logged-in terminal exposes recent browsing as a read-only board', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  const token = await register(request, appUrl, 'recent_ui_user');
  const added = await (await request.post(appUrl + '/api/recent/add', { data: { token, secid: '0.100001', name: '页面样本股' } })).json();
  expect(added.list).toEqual(expect.arrayContaining([expect.objectContaining({ s: '0.100001', n: '页面样本股' })]));
  const latest = [{ s: '0.100002', n: '当前样本股' }, ...added.list];
  await page.route('**/api/recent/get', route => route.fulfill({ json: added }));
  await page.route('**/api/recent/add', route => route.fulfill({ json: { code: 0, list: latest } }));
  await page.addInitScript(value => localStorage.setItem('tdx_token', value), token);
  await page.goto(appUrl + '/terminal/?view=analysis&secid=0.100002');
  await expect(page.locator('#board-chips')).toContainText('最近浏览');
  await page.locator('#board-chips button:visible', { hasText: '最近浏览' }).click();
  await expect(page.locator('#watchlist-table')).toContainText('页面样本股');
  await expect(page.locator('#board-chips button:visible', { hasText: '最近浏览' })).toHaveClass(/active/);
});

test('positions board sorts by market value and shows derived holding fields without persisting it', async ({ page, request, appUrl }) => {
  const token = await register(request, appUrl, 'positions_board_user');
  await request.post(appUrl + '/api/trade/state', { data: { token, state: {
    cash: 97000, capital: 100000,
    positions: {
      '0.100001': { name: '低市值股', shares: 100, cost: 8, price: 9, mktValue: 900 },
      '1.600001': { name: '高市值股', shares: 100, cost: 10, price: 12, mktValue: 1200 },
    },
    orders: [], pending: [], equity: [], intraday: [],
    trades: [
      { t: Date.parse('2026-11-20T02:00:00Z'), side: 'B', secid: '0.100001', price: 8, shares: 100 },
      { t: Date.parse('2026-11-24T02:00:00Z'), side: 'B', secid: '1.600001', price: 10, shares: 100 },
    ],
  } } });
  await page.addInitScript(value => localStorage.setItem('tdx_token', value), token);
  await page.route('**/api/watchlist-ex?*', route => route.fulfill({ json: { code: 0, map: {
    '1.600001': { code: '600001', name: '高市值股', price: 12, prevClose: 10, pct: 20 },
    '0.100001': { code: '100001', name: '低市值股', price: 9, prevClose: 10, pct: -10 },
  } } }));
  await page.goto(appUrl + '/terminal/?view=analysis&secid=1.600001');
  const board = page.locator('#board-chips button:visible', { hasText: '持仓' });
  await expect(board).toBeVisible();
  await board.click();
  const rows = page.locator('#watchlist-table tbody tr[data-secid]');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute('data-secid', '1.600001');
  await expect(rows.first()).toContainText('高市值股');
  await expect(rows.first()).toContainText('12.00');
  await expect(rows.first()).toContainText('20.00%');
  await expect(rows.locator('.wl-x')).toHaveCount(0);
  await expect(board).toHaveCount(1);
});
