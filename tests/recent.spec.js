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
  await page.route('**/api/recent/get', route => route.fulfill({ json: added }));
  await page.addInitScript(value => localStorage.setItem('tdx_token', value), token);
  await page.goto(appUrl + '/terminal/?view=analysis&secid=0.100001');
  await expect(page.locator('#board-chips')).toContainText('最近浏览');
  await page.locator('#board-chips button:visible', { hasText: '最近浏览' }).click();
  await expect(page.locator('#watchlist-table')).toContainText('页面样本股');
  await expect(page.locator('#board-chips button:visible', { hasText: '最近浏览' })).toHaveClass(/active/);
});
