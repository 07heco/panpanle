const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const { importUserData } = require('../scripts/import-user-data');

const project = path.resolve(__dirname, '..');
const fixture = path.join(__dirname, 'fixtures', 'three-users');
const users = ['test_user_01', 'test_user_02', 'test_user_03'];
const passwordHash = crypto.createHash('sha256').update('PanPanle-Test-Only-2026!').digest('hex');
const read = file => JSON.parse(nodeFs.readFileSync(file, 'utf8'));

function startServer(root, dataDir) {
  const child = spawn(process.execPath, [path.join(__dirname, 'start-test-app.js'), path.join(project, 'server.js')], {
    cwd: root,
    windowsHide: true,
    env: {
      ...process.env,
      PANPANLE_PROJECT_DIR: root,
      PANPANLE_DATA_DIR: dataDir,
      PANPANLE_CACHE_DIR: path.join(root, 'cache'),
      PANPANLE_MARKET_DATA_DIR: path.join(root, 'market-data'),
      PANPANLE_MYSQL_HISTORY_URL: '',
      PANPANLE_DISABLE_EQUITY_SCHEDULER: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = readline.createInterface({ input: child.stdout });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('测试服务启动超时')), 10000);
    lines.on('line', line => {
      const match = /^TEST_SERVER=(\d+)$/.exec(line);
      if (match) { clearTimeout(timer); resolve('http://127.0.0.1:' + match[1]); }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('测试服务提前退出：' + code)); });
  });
  return { child, lines, ready, closed };
}

test('committed three-user fixture imports and keeps account data isolated', async ({ request }) => {
  const root = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'ppl-three-users-fixture-'));
  const dataDir = path.join(root, 'data');
  let server;
  try {
    const dryTarget = path.join(root, 'dry-run');
    expect(importUserData(fixture, dryTarget, { dryRun: true })).toMatchObject({ users: 3, verifiedFiles: 9 });
    expect(nodeFs.existsSync(dryTarget)).toBe(false);
    const report = importUserData(fixture, dataDir);
    expect(report).toMatchObject({ users: 3, verifiedFiles: 9, avatars: 3 });
    expect(report.accounts.map(item => ({ positions: item.positions, trades: item.trades, orders: item.orders, pending: item.pending, recent: item.recent })))
      .toEqual([
        { positions: 3, trades: 9, orders: 11, pending: 1, recent: 0 },
        { positions: 1, trades: 10, orders: 10, pending: 2, recent: 0 },
        { positions: 2, trades: 3, orders: 3, pending: 0, recent: 2 },
      ]);

    const doctor = spawnSync(process.execPath, [path.join(project, 'scripts', 'doctor.js'), '--json'], {
      encoding: 'utf8', env: { ...process.env, PANPANLE_DATA_DIR: dataDir },
    });
    expect(doctor.status).toBe(0);
    expect(JSON.parse(doctor.stdout).summary).toEqual({ ok: 6, warn: 0, err: 0 });

    server = startServer(root, dataDir);
    const url = await server.ready;
    const post = async (route, data) => (await request.post(url + '/api/' + route, { data })).json();
    const tokens = [];
    const states = [];
    for (const user of users) {
      const login = await post('user/login', { user, hash: passwordHash });
      expect(login.code).toBe(0);
      tokens.push(login.token);
      const state = await post('trade/getstate', { token: login.token, versioned: true });
      expect(state.code).toBe(0);
      states.push(state.state);
      expect((await post('watchlist/getstate', { token: login.token })).code).toBe(0);
    }
    expect(states.map(state => Object.keys(state.positions || {}).length)).toEqual([3, 1, 2]);
    expect(states.map(state => (state.trades || []).length)).toEqual([9, 10, 3]);
    expect((await post('recent/get', { token: tokens[0] })).list).toEqual([]);
    expect((await post('recent/get', { token: tokens[2] })).list).toHaveLength(2);
    const profile = (await post('user/profile/get', { token: tokens[0] })).profile;
    expect(profile.avatar).toMatch(/^\/api\/community\/img\//);
    expect((await request.get(url + profile.avatar)).status()).toBe(200);
    expect(states[0]).not.toEqual(states[1]);
  } finally {
    if (server) { server.lines.close(); server.child.kill(); await server.closed; }
    nodeFs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
