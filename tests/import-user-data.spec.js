const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const { useFixedMarket } = require('./fixtures');
const { importUserData } = require('../scripts/import-user-data');

const sha = value => createHash('sha256').update(value).digest('hex');
const passwordHash = sha('fixture-password-only');
const names = ['测试甲', '测试乙', '测试丙'];
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6qukAAAAASUVORK5CYII=', 'base64');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

function exportFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-user-import-'));
  const source = path.join(root, 'source');
  const target = path.join(root, 'converted');
  const accounts = {};
  const files = [];
  const add = (rel, value) => { write(path.join(source, rel), value); files.push(rel); };
  names.forEach((user, index) => {
    const salt = String(index + 1).repeat(32);
    accounts[user] = { salt, hash: sha(salt + passwordHash), created: 1795996800000,
      profile: { nickname: '测试昵称' + index, avatar: index ? '' : '/api/community/img/old-avatar.png' } };
    const pending = index === 0
      ? [{ id: 'buy-1', secid: '1.600000', name: '测试股票', side: 'B', price: 10, shares: 100, frozen: 1005.01, t: 1796086800000 }]
      : index === 1
        ? [{ id: 'sell-1', secid: '1.600000', name: '测试股票', side: 'S', price: 12, shares: 100, t: 1796086800000 }]
        : [];
    const record = { secid: '1.600000', name: '测试股票', side: 'B', price: 10, shares: 200, fee: 5.02, t: 1796086800000 };
    add(`trade/${user}.json`, { capital: 100000, cash: 97000 - index,
      positions: { '1.600000': { name: '测试股票', shares: 200, price: 10, cost: 10,
        mktValue: 2000, frozen: index === 1 ? 100 : 0, todayBuy: 0, t1Date: null } },
      trades: [record], orders: [{ ...record, status: '全部成交' }], pending,
      equity: [{ d: '2026-12-01', v: 100000 }, { d: '2026-12-02', v: 99000 }],
      intraday: [{ t: 1796176800000, v: 99000, r: 0.02 }], costFeeVer: 2,
      daySnap: { d: '2026-12-02', v: 99000 } });
    add(`boards/${user}.json`, { rev: 12, updated: 1796356800000, cur: 'default', boards: [
      { id: 'default', name: '自选股', kind: 'list', stocks: [{ s: '1.600000', n: '测试股票', t: '测试标记', c: '#ff0000' }] },
      { id: '__positions', name: '持仓', kind: 'positions', stocks: [] },
    ] });
  });
  add('accounts.json', accounts);
  add(`recent/${names[0]}.json`, { updated: 1796356800000, list: [{ s: '1.600000', n: '测试股票', at: 1796356800000 }] });
  add('community-uploads/old-avatar.png', image);
  write(path.join(source, 'manifest.json'), { format: 1, kind: 'ppl-users-export', exportedAt: '2026-12-04T12:42:43.283Z',
    users: names.map(user => ({ user })), files: files.map(rel => {
      const bytes = fs.readFileSync(path.join(source, rel));
      return { rel, size: bytes.length, sha256: sha(bytes) };
    }) });
  return { root, source, target };
}

function reviseManifest(source, rel) {
  const manifest = read(path.join(source, 'manifest.json'));
  const bytes = fs.readFileSync(path.join(source, rel));
  Object.assign(manifest.files.find(file => file.rel === rel), { size: bytes.length, sha256: sha(bytes) });
  write(path.join(source, 'manifest.json'), manifest);
}

test('import preserves credentials, full trading state and ownership using the current layout', () => {
  const { root, source, target } = exportFixture();
  try {
    const before = fs.readFileSync(path.join(source, 'accounts.json'));
    const result = importUserData(source, target);
    expect(result.users).toBe(3);
    expect(result.verifiedFiles).toBe(9);
    const accounts = read(path.join(target, 'accounts.json'));
    names.forEach(user => {
      const original = read(path.join(source, 'accounts.json'))[user];
      expect(accounts[user]).toMatchObject({ salt: original.salt, hash: original.hash, created: original.created });
      const trade = read(path.join(target, 'state', 'trade', sha(user) + '.json'));
      expect(trade.revision).toBe(1);
      expect(trade.value).toEqual(read(path.join(source, 'trade', user + '.json')));
      const boards = read(path.join(target, 'state', 'watchlist', sha(user) + '.json'));
      expect(boards).toEqual({ revision: 1, value: read(path.join(source, 'boards', user + '.json')).boards.slice(0, 1) });
    });
    expect(read(path.join(target, 'recent', sha(names[0]) + '.json'))).toEqual(read(path.join(source, 'recent', names[0] + '.json')).list);
    const filename = path.basename(accounts[names[0]].profile.avatar);
    expect(filename).toMatch(/^[a-f0-9-]{36}\.png$/);
    expect(fs.readFileSync(path.join(target, 'community-uploads', filename))).toEqual(image);
    expect(read(path.join(target, 'community-uploads', filename + '.json'))).toEqual({ user: names[0] });
    expect(read(path.join(target, 'sessions.json'))).toEqual({});
    expect(read(path.join(target, 'community.json'))).toEqual({});
    expect(fs.readFileSync(path.join(source, 'accounts.json'))).toEqual(before);
    expect(JSON.stringify(result)).not.toContain(passwordHash);
    expect(JSON.stringify(result)).not.toContain(names[0]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dry-run creates no target or parent and repeated imports never overwrite data', () => {
  const { root, source, target } = exportFixture();
  try {
    const nested = path.join(root, 'not-created', 'target');
    expect(importUserData(source, nested, { dryRun: true }).dryRun).toBe(true);
    expect(fs.existsSync(path.dirname(nested))).toBe(false);
    importUserData(source, target);
    const before = fs.readFileSync(path.join(target, 'accounts.json'));
    expect(() => importUserData(source, target)).toThrow(/目标目录已存在/);
    expect(fs.readFileSync(path.join(target, 'accounts.json'))).toEqual(before);
    expect(() => importUserData(source, path.join(source, 'nested'))).toThrow(/源目录/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('checksum failures and manifest paths outside the package leave no output', () => {
  const { root, source, target } = exportFixture();
  try {
    const file = path.join(source, 'accounts.json');
    fs.appendFileSync(file, ' ');
    expect(() => importUserData(source, target)).toThrow(/校验/);
    expect(fs.existsSync(target)).toBe(false);
    reviseManifest(source, 'accounts.json');
    const manifest = read(path.join(source, 'manifest.json'));
    manifest.files[0].rel = '../outside.json';
    write(path.join(source, 'manifest.json'), manifest);
    expect(() => importUserData(source, target)).toThrow(/路径/);
    expect(fs.existsSync(target)).toBe(false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('invalid schemas, frozen orders and missing avatar ownership fail before writing', () => {
  for (const change of ['trade', 'frozen', 'avatar']) {
    const { root, source, target } = exportFixture();
    try {
      const rel = change === 'avatar' ? 'accounts.json' : `trade/${names[0]}.json`;
      const value = read(path.join(source, rel));
      if (change === 'trade') value.cash = -1;
      else if (change === 'frozen') delete value.pending[0].frozen;
      else value[names[0]].profile.avatar = '/api/community/img/missing.png';
      write(path.join(source, rel), value);
      reviseManifest(source, rel);
      expect(() => importUserData(source, target)).toThrow();
      expect(fs.existsSync(target)).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('CLI help is read-only and errors do not dump credential contents', () => {
  const script = path.join(__dirname, '..', 'scripts', 'import-user-data.js');
  const result = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('--dry-run');
});

test('imported users log in through existing pages and retain isolated data after saves', async ({ page, request }) => {
  const { root, source, target } = exportFixture();
  let child;
  let closed;
  try {
    importUserData(source, target);
    child = spawn(process.execPath, [path.join(__dirname, 'start-test-app.js'), path.join(__dirname, '..', 'server.js')], {
      cwd: root, windowsHide: true, env: { ...process.env,
        PANPANLE_PROJECT_DIR: root, PANPANLE_DATA_DIR: target, PANPANLE_CACHE_DIR: path.join(root, 'cache'),
        PANPANLE_MARKET_DATA_DIR: path.join(root, 'market-data'), PANPANLE_MYSQL_HISTORY_URL: '',
        PANPANLE_DISABLE_EQUITY_SCHEDULER: '1',
      }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    closed = new Promise(resolve => child.once('close', resolve));
    child.stderr.resume();
    const lines = readline.createInterface({ input: child.stdout });
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('测试服务启动超时')), 10000);
      lines.on('line', line => { const match = /^TEST_SERVER=(\d+)$/.exec(line); if (match) { clearTimeout(timer); resolve(match[1]); } });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('测试服务提前退出')); });
    });
    const url = 'http://127.0.0.1:' + port;
    const post = async (endpoint, data) => (await request.post(url + '/api/' + endpoint, { data })).json();
    const tokens = [];
    for (const user of names) {
      const login = await post('user/login', { user, hash: passwordHash });
      expect(login.code).toBe(0);
      tokens.push(login.token);
      const saved = await post('trade/getstate', { token: login.token, versioned: true, performance: true });
      const original = read(path.join(source, 'trade', user + '.json'));
      expect(saved.state).toEqual(original);
      expect(saved.performance.total).toBeCloseTo(original.cash + 2000 + original.pending.filter(x => x.side === 'B').reduce((sum, x) => sum + x.frozen, 0), 8);
      const boards = await post('watchlist/getstate', { token: login.token });
      expect(boards.boards).toHaveLength(1);
    }
    expect((await post('recent/get', { token: tokens[0] })).list).toHaveLength(1);
    expect((await post('recent/get', { token: tokens[1] })).list).toEqual([]);
    const profile = (await post('user/profile/get', { token: tokens[0] })).profile;
    expect((await request.get(url + profile.avatar)).status()).toBe(200);
    expect((await post('user/profile/save', { token: tokens[0], ...profile })).code).toBe(0);

    await useFixedMarket(page);
    await page.route('**/api/recent/**', route => route.fallback());
    await page.route('**/api/community/img/**', route => route.fallback());
    await page.clock.install({ time: new Date('2026-12-04T12:00:00+08:00') });
    for (const user of names) {
      await page.goto(url + '/?view=user&panel=login');
      await page.locator('#login-user').fill(user);
      await page.locator('#login-pwd').fill('fixture-password-only');
      await page.locator('#login-submit').click();
      await expect(page.locator('#ah-account')).toHaveText(user);
      await page.goto(url + '/?view=user&panel=trade');
      await expect(page.locator('#position-table tbody tr')).toHaveCount(1);
      await expect(page.locator('#trade-log tbody tr')).toHaveCount(1);
      await page.goto(url + '/?view=user&panel=orders');
      await page.locator('#order-subtabs [data-opage="histOrders"]').click();
      const historyOrders = page.locator('#orders-table tbody tr');
      if (user !== names[2]) await expect(historyOrders).not.toHaveCount(0);
      await page.locator('#order-subtabs [data-opage="histTrades"]').click();
      const historyTrades = page.locator('#orders-table tbody tr');
      if (user !== names[2]) await expect(historyTrades).not.toHaveCount(0);
    }
    const otherBefore = await post('trade/getstate', { token: tokens[1], versioned: true });
    const current = await post('trade/getstate', { token: tokens[0], versioned: true });
    const state = structuredClone(current.state);
    const [order] = state.pending;
    if (order) {
      state.pending = [];
      state.cash += order.frozen;
      state.orders.unshift({ t: order.t, orderId: order.id, side: order.side, secid: order.secid,
        name: order.name, price: order.price, shares: order.shares, fee: 0, status: '已撤单' });
    }
    expect((await post('trade/state', { token: tokens[0], owner: names[0], revision: current.revision, state })).code).toBe(0);
    const relogin = await post('user/login', { user: names[0], hash: passwordHash });
    expect((await post('trade/getstate', { token: relogin.token, versioned: true })).state).toEqual(state);
    expect(await post('trade/history', { token: relogin.token })).toMatchObject({
      code: 0, revision: current.revision + 1,
    });
    expect((await post('trade/getstate', { token: tokens[1], versioned: true })).state).toEqual(otherBefore.state);
    expect((await post('trade/state', { token: tokens[1], owner: names[0], revision: otherBefore.revision, state })).code).toBe(1);
    lines.close();
  } finally {
    if (child) { child.kill(); await closed; }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
