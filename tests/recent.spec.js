const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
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

test('legacy board named recent is merged into account history and shown once', async ({ page, request, appUrl }) => {
  const token = await register(request, appUrl, 'recent_merge_user');
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();

  await post('recent/add', { token, secid: '0.100003', name: '最近记录' });
  await post('recent/add', { token, secid: '0.100002', name: '最近记录' });
  const saved = await post('watchlist/state', {
    token,
    revision: 0,
    boards: [
      { id: 'default', name: '自选股', stocks: [{ s: '0.100001', n: '自选股票' }] },
      { id: 'b_old_recent', name: '最近浏览', stocks: [
        { s: '0.100004', n: '旧记录一' },
        { s: '0.100002', n: '重复记录' },
        { s: '1.000001', n: '上证指数' },
        { s: '0.100005', n: '旧记录二' },
      ] },
    ],
  });
  expect(saved).toMatchObject({ code: 0, recentMigrated: true, boards: [{ id: 'default' }] });

  const boards = await post('watchlist/getstate', { token });
  expect(boards.boards.map(board => board.id)).toEqual(['default']);
  const reread = await post('watchlist/getstate', { token });
  expect(reread.recentMigrated).toBeUndefined();
  expect(reread.revision).toBe(boards.revision);
  const recent = await post('recent/get', { token });
  expect(recent.list.map(item => item.s)).toEqual(['0.100002', '0.100003', '0.100004', '0.100005']);
  expect(recent.list[0].n).toBe('最近记录');

  await useFixedMarket(page);
  await page.addInitScript(value => localStorage.setItem('tdx_token', value), token);
  await page.goto(appUrl + '/terminal/?view=analysis&secid=0.100001');
  await expect(page.locator('#board-chips button:visible', { hasText: '最近浏览' })).toHaveCount(1);
});

test('stored legacy recent board migrates once on read and remains account-scoped', async ({ request, appUrl, appInstance }) => {
  const token = await register(request, appUrl, 'recent_read_user');
  const otherToken = await register(request, appUrl, 'recent_other_user');
  const digest = createHash('sha256').update('recent_read_user').digest('hex');
  const file = path.join(appInstance.dataDir, 'state', 'watchlist', digest + '.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ revision: 1, value: [
    { id: 'default', name: '自选股', stocks: [] },
    { id: 'b_old_recent', name: '最近浏览', stocks: [{ s: '0.100010', n: '旧数据个股' }] },
  ] }));
  const post = async (route, session) => (await request.post(appUrl + '/api/' + route, { data: { token: session } })).json();

  const migrated = await post('watchlist/getstate', token);
  expect(migrated).toMatchObject({ code: 0, revision: 2, recentMigrated: true, boards: [{ id: 'default' }] });
  const persisted = JSON.parse(await readFile(file, 'utf8'));
  expect(persisted.value).toEqual(migrated.boards);
  expect((await post('recent/get', token)).list).toMatchObject([{ s: '0.100010', n: '旧数据个股' }]);
  expect(await post('recent/get', otherToken)).toEqual({ code: 0, list: [] });

  const reread = await post('watchlist/getstate', token);
  expect(reread.recentMigrated).toBeUndefined();
  expect(reread.revision).toBe(2);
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
