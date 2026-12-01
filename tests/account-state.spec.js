const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

const hash = createHash('sha256').update('temporary-only-password').digest('hex');

test('Chinese accounts have separate storage and stale revisions cannot overwrite it', async ({ request, appUrl }) => {
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const first = (await post('user/register', { user: '甲方', hash })).token;
  const second = (await post('user/register', { user: '乙方', hash })).token;
  expect(first && second).toBeTruthy();
  const put = (token, cash, revision) => post('trade/state', { token, revision, state: { cash } });
  const get = token => post('trade/getstate', { token, versioned: true });
  expect(await put(first, 50000, 0)).toEqual({ code: 0, revision: 1 });
  expect(await put(second, 23000, 0)).toEqual({ code: 0, revision: 1 });
  const otherDevice = (await post('user/login', { user: '甲方', hash })).token;
  expect(await get(otherDevice)).toMatchObject({ code: 0, revision: 1, state: { cash: 50000 } });
  expect(await put(first, 51000, 1)).toMatchObject({ code: 0, revision: 2 });
  expect(await put(otherDevice, 52000, 1)).toMatchObject({ code: 2, revision: 2, state: { cash: 51000 } });
  expect(await get(second)).toMatchObject({ code: 0, state: { cash: 23000 } });
});

test('desktop trades and watchlist are visible in a separate mobile session', async ({ browser, page, request, appUrl }) => {
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const username = 'paired_trial';
  const desktop = (await post('user/register', { user: username, hash })).token;
  const mobile = (await post('user/login', { user: username, hash })).token;
  await useFixedMarket(page);
  await page.addInitScript(token => {
    localStorage.setItem('tdx_token', token);
    localStorage.setItem('tdx_trade_v1', JSON.stringify({ cash: 123456 }));
    localStorage.setItem('tdx_boards', JSON.stringify([{ id: 'default', name: '访客板块', stocks: [{ s: '1.600001' }] }]));
  }, desktop);
  await page.goto(appUrl + '/?view=user&panel=trade');
  await page.waitForFunction(() => Trade.sync.session?.ready && App.boardsSync.session?.ready);
  const placed = await page.evaluate(() => {
    const initial = Trade.totalAssets();
    const order = Trade.buy('1.600000', '样本股票', 10, 100, { preClose: 10 });
    return { initial, balance: Trade.totalAssets(), frozen: Trade.frozenCash(), id: order.id };
  });
  expect(placed.initial).toBe(1000000);
  expect(placed.balance).toBe(placed.initial);
  expect(placed.frozen).toBeGreaterThan(1000);
  expect(placed.id).toBeTruthy();
  await page.evaluate(orderId => Trade.cancelOrder(orderId), placed.id);
  expect(await page.evaluate(() => [Trade.totalAssets(), Trade.frozenCash()])).toEqual([1000000, 0]);

  await page.evaluate(() => {
    Trade.buy('1.600000', '样本股票', 10, 100, { preClose: 10 });
    Trade.isTradeTime = () => true;
    Trade.matchAll({ '1.600000': 10 });
    App.addToWatchlist('1.600000', '样本股票');
  });
  await expect.poll(async () => (await post('trade/getstate', { token: mobile })).state?.trades?.length).toBe(1);
  await expect.poll(async () => (await post('watchlist/getstate', { token: mobile })).boards?.[0].stocks).toEqual([
    expect.objectContaining({ s: '1.600000' }),
  ]);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await phone.addInitScript(token => localStorage.setItem('tdx_token', token), mobile);
    const screen = await phone.newPage();
    await screen.goto(appUrl + '/account/');
    await expect(screen.getByRole('heading', { name: '账户总览' })).toBeVisible();
    await expect(screen.getByRole('cell', { name: '样本股票' }).first()).toBeVisible();
    await expect(screen.getByText('已撤单', { exact: true })).toBeVisible();
    await useFixedMarket(screen);
    await screen.goto(appUrl + '/terminal/?secid=1.600000');
    await screen.waitForFunction(() => typeof App !== 'undefined' && App.boardsSync.session?.ready);
    expect(await screen.evaluate(() => App.getWatchlist())).toEqual(['1.600000']);
  } finally {
    await phone.close();
  }
});
