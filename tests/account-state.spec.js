const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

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

test('trade state rejects new index activity but keeps old orders cancellable', async ({ request, appUrl, appInstance }) => {
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const owner = 'legacy_index_compat';
  const { token } = await post('user/register', { user: owner, hash });
  const get = () => post('trade/getstate', { token, versioned: true });
  const save = (state, revision) => post('trade/state', { token, revision, state });
  const oldIndex = { id: 'I1', secid: '1.000001', side: 'B', price: 10, shares: 100, t: 1, frozen: 1005.01 };
  expect(await save({ cash: 98994.99, pending: [oldIndex] }, 0)).toMatchObject({ code: 1 });
  expect(await get()).toMatchObject({ revision: 0, state: null });

  const legacyFolder = path.join(appInstance.dataDir, 'trade');
  await mkdir(legacyFolder, { recursive: true });
  const legacyFile = path.join(legacyFolder, owner.replace(/[^\w.-]/g, '_') + '.json');
  const oldState = { cash: 98994.99, pending: [oldIndex] };
  await writeFile(legacyFile, JSON.stringify(oldState));
  expect(await get()).toMatchObject({ revision: 0, state: oldState });
  const { id, frozen, ...record } = oldIndex;
  const indexFill = { ...record, orderId: id };
  expect(await save({ cash: oldState.cash, trades: [indexFill] }, 0)).toMatchObject({ code: 1 });
  const indexCancellation = { ...indexFill, status: '已撤单' };
  const szStock = { ...oldIndex, secid: '0.000001', id: 'S1', t: 2 };
  expect(await save({ cash: oldState.cash, orders: [indexCancellation], pending: [szStock] }, 0))
    .toMatchObject({ code: 0, revision: 1 });
  expect(await get()).toMatchObject({ revision: 1, state: { pending: [szStock], orders: [indexCancellation] } });
});

test('trade state protects records and restores only the current account to a new revision', async ({ request, appUrl, appInstance }) => {
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const owner = '恢复账号';
  const { token } = await post('user/register', { user: owner, hash });
  const other = (await post('user/register', { user: '恢复隔离', hash })).token;
  const save = (state, revision, options = {}) => post('trade/state', { token, owner, state, revision, ...options });
  const read = () => post('trade/getstate', { token, versioned: true });
  const restore = (targetRevision, revision, session = token) => post('trade/restore', { token: session, targetRevision, revision });
  const pending = { id: 'P1', secid: '1.600000', side: 'B', price: 10, shares: 100, t: 1, frozen: 1005.01 };
  const pendingState = { cash: 98994.99, pending: [pending] };
  const empty = { cash: 100000, capital: 100000, positions: {}, pending: [], trades: [], orders: [], equity: [] };
  expect(await read()).toEqual({ code: 0, state: null, revision: 0 });
  expect(await save(pendingState, 0, { owner: '恢复隔离' })).toMatchObject({ code: 1 });
  expect(await post('trade/state', { token, state: pendingState })).toEqual({ code: 0 });
  expect(await save(empty, 1)).toMatchObject({ code: 1 });
  expect(await read()).toMatchObject({ state: pendingState, revision: 1 });

  const position = { shares: 100, price: 10, cost: 10, mktValue: 1000 };
  const bought = { secid: pending.secid, side: 'B', price: 10, shares: 100, t: 2 };
  const filled = { ...empty, cash: pendingState.cash, positions: { [pending.secid]: position },
    trades: [bought], orders: [{ ...bought, status: '全部成交' }] };
  expect(await save(filled, 1)).toEqual({ code: 0, revision: 2 });
  expect(await save({ ...filled, positions: {} }, 2)).toMatchObject({ code: 1 });
  expect(await save({ ...filled, trades: [] }, 2)).toMatchObject({ code: 1 });
  const sold = { ...bought, side: 'S', t: 3 };
  const closed = { ...filled, cash: 99989.48, positions: {}, trades: [sold, bought],
    orders: [{ ...sold, status: '全部成交' }, ...filled.orders] };
  expect(await save(closed, 2)).toEqual({ code: 0, revision: 3 });

  expect(await save(empty, 3, { reset: true })).toEqual({ code: 0, revision: 4 });
  expect(await post('trade/history', { token: other })).toEqual({ code: 0, revision: 0, versions: [] });
  expect(await restore(1, 0, other)).toMatchObject({ code: 1 });
  expect(await post('trade/history', { token })).toMatchObject({
    code: 0, versions: [{ revision: 3 }, { revision: 2 }, { revision: 1 }],
  });
  expect(await restore(1, 3)).toMatchObject({ code: 2, revision: 4, state: empty });
  expect(await restore(1, 4)).toMatchObject({ code: 0, revision: 5, state: pendingState });
  expect(await read()).toMatchObject({ revision: 5, state: pendingState });
  const cancelled = { ...empty, orders: [{ ...pending, status: '已撤单' }] };
  expect(await save(cancelled, 5)).toEqual({ code: 0, revision: 6 });

  const log = await readFile(path.join(appInstance.dataDir, 'state', 'trade', '_audit.jsonl'), 'utf8');
  const account = createHash('sha256').update(owner).digest('hex');
  const events = log.trim().split('\n').map(JSON.parse).filter(event => event.account === account);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'save', revision: 1 }),
    expect.objectContaining({ action: 'reject-owner' }),
    expect.objectContaining({ action: 'reject-records', revision: 1 }),
    expect.objectContaining({ action: 'reset', revision: 4 }),
    expect.objectContaining({ action: 'reject-revision', revision: 4 }),
    expect.objectContaining({ action: 'restore', revision: 5, restoredFrom: 1 }),
  ]));
  expect(log).not.toContain(token);
  expect(log).not.toContain(owner);
  expect(log).not.toContain('98994.99');
});

test('trade reset and recovery wait for the server and refresh from the saved revision', async ({ page, browser, request, appUrl }) => {
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const { token } = await post('user/register', { user: 'recovery_ui', hash });
  await post('trade/state', { token, state: { cash: 175000 } });
  await useFixedMarket(page);
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), token);
  await page.goto(appUrl + '/terminal/?view=user&panel=account');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  const reset = page.getByRole('button', { name: '初始资产重置' });
  const confirm = page.getByRole('button', { name: '确认重置' });
  await reset.click();
  await page.route('**/api/trade/state', route => route.fulfill({ json: { code: 1, msg: '模拟保存失败' } }), { times: 1 });
  await confirm.click();
  await expect(page.getByText('模拟保存失败', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(175000);
  await confirm.click();
  await expect(confirm).toBeHidden();
  expect(await page.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(1000000);
  await page.reload();
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await page.getByRole('button', { name: '模拟盘存档历史' }).click();
  await page.getByRole('button', { name: '恢复所选存档' }).click();
  await expect.poll(() => page.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(175000);
  expect(await post('trade/getstate', { token, versioned: true })).toMatchObject({ revision: 3, state: { cash: 175000 } });
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await phone.addInitScript(token => localStorage.setItem('tdx_token', token), token);
    const account = await phone.newPage();
    await useFixedMarket(account);
    await account.goto(appUrl + '/account/');
    await expect.poll(() => account.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(175000);
  } finally {
    await phone.close();
  }
});

test('failed and delayed account reads cannot initialize or replace a different account', async ({ page, context, request, appUrl }) => {
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const first = (await post('user/register', { user: '换号先', hash })).token;
  const second = (await post('user/register', { user: '换号后', hash })).token;
  await post('trade/state', { token: first, state: { cash: 290000 } });
  await post('trade/state', { token: second, state: { cash: 580000 } });
  await useFixedMarket(page);
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), second);
  await page.goto(appUrl + '/terminal/?view=user&panel=account');
  const otherTab = await context.newPage();
  await otherTab.goto(appUrl + '/account/');
  const rejectFirstAccountReads = route => {
    if (route.request().postDataJSON().token !== first) return route.fallback();
    return route.fulfill({ json: { code: 1, msg: '模拟读取失败' } });
  };
  await page.route('**/api/trade/getstate', rejectFirstAccountReads);
  await otherTab.evaluate(token => localStorage.setItem('tdx_token', token), first);
  await expect(page.getByText('模拟读取失败', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Trade.canEdit())).toBe(false);
  expect(await post('trade/getstate', { token: first, versioned: true })).toMatchObject({ revision: 1, state: { cash: 290000 } });
  await page.unroute('**/api/trade/getstate', rejectFirstAccountReads);

  let reply;
  await page.route('**/api/trade/getstate', route => {
    if (route.request().postDataJSON().token !== first) return route.fallback();
    reply = () => route.fulfill({ json: { code: 0, revision: 1, state: { cash: 290000 } } });
  });
  const oldRead = page.evaluate(() => Trade.sync.refresh());
  await expect.poll(() => Boolean(reply)).toBe(true);
  await otherTab.evaluate(token => localStorage.setItem('tdx_token', token), second);
  await expect.poll(() => page.evaluate(() => typeof Trade === 'undefined' ? null : Trade.state.cash)).toBe(580000);
  await reply();
  await oldRead;
  expect(await page.evaluate(() => [UserMod.current(), Trade.state.cash, Trade.canEdit()])).toEqual(['换号后', 580000, true]);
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
  await page.goto(appUrl + '/terminal/?view=user&panel=trade');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && typeof App !== 'undefined'
    && Trade.sync.session?.ready && App.boardsSync.session?.ready);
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
    await expect(screen.locator('#panel-account')).toBeVisible();
    await screen.locator('#ah-hold').click();
    await expect(screen.getByRole('cell', { name: '样本股票' }).first()).toBeVisible();
    await screen.locator('#user-back-btn').click();
    await screen.locator('[data-jump="todayOrders"]').click();
    await expect(screen.getByText('已撤单', { exact: true })).toBeVisible();
    await useFixedMarket(screen);
    await screen.goto(appUrl + '/terminal/?secid=1.600000');
    await screen.waitForFunction(() => typeof App !== 'undefined' && App.boardsSync.session?.ready);
    expect(await screen.evaluate(() => App.getWatchlist())).toEqual(['1.600000']);
  } finally {
    await phone.close();
  }
});
