const { test, expect } = require('@playwright/test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { rebuildState, rebuildSettledState, beijingDate } = require('../backend/modules/equity-rebuild');

test('user report includes rotated account events', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-report-'));
  fs.writeFileSync(path.join(root, 'accounts.json'), JSON.stringify({ report_user: { created: 1 } }));
  fs.writeFileSync(path.join(root, 'user-events.jsonl.1'), JSON.stringify({ user: 'report_user', event: 'login', ts: 1 }) + '\n');
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'user-report.js'), 'report_user', '--json'], { encoding: 'utf8', env: { ...process.env, PANPANLE_DATA_DIR: root } });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).events).toBe(1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('doctor detects orphan sessions, trade snapshots and rotated events', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const crypto = require('node:crypto');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-doctor-orphans-'));
  fs.writeFileSync(path.join(root, 'accounts.json'), JSON.stringify({ known_user: { created: 1 } }));
  fs.writeFileSync(path.join(root, 'sessions.json'), JSON.stringify({ live: { user: 'missing_user', expires: Date.now() + 60000 } }));
  const tradeDir = path.join(root, 'state', 'trade');
  fs.mkdirSync(tradeDir, { recursive: true });
  const orphanDigest = crypto.createHash('sha256').update('missing_user').digest('hex');
  fs.writeFileSync(path.join(tradeDir, orphanDigest + '.json'), JSON.stringify({ cash: 1 }));
  fs.writeFileSync(path.join(root, 'user-events.jsonl.1'), JSON.stringify({ user: 'missing_user', event: 'login', ts: 1 }) + '\n');
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'doctor.js'), '--json'], { encoding: 'utf8', env: { ...process.env, PANPANLE_DATA_DIR: root } });
  const items = JSON.parse(result.stdout).items;
  expect(items.find(item => item.name === '会话表').detail).toContain('孤儿 1');
  expect(items.find(item => item.name === '交易存档').detail).toContain('孤儿 1');
  expect(items.find(item => item.name === '账户事件').detail).toContain('孤儿 1');
  fs.rmSync(root, { recursive: true, force: true });
});

test('equity rebuild fills only missing days from the latest intraday point', () => {
  const value = {
    equity: [{ d: '2026-12-01', v: 100 }],
    intraday: [{ t: Date.parse('2026-12-02T07:30:00Z'), v: 101, r: 0.1 }, { t: Date.parse('2026-12-02T08:00:00Z'), v: 102, r: 0.2 }],
  };
  expect(rebuildState(value)).toMatchObject({ changed: true, added: 1 });
  expect(value.equity).toEqual([{ d: '2026-12-01', v: 100 }, { d: '2026-12-02', v: 102, r: 0.2, est: true }]);
  expect(rebuildState(value).changed).toBe(false);
});

test('rebuild respects a date boundary and uses Beijing dates', () => {
  expect(beijingDate(Date.parse('2026-12-02T16:00:00Z'))).toBe('2026-12-03');
  const value = { equity: [], intraday: [{ t: Date.parse('2026-12-03T01:00:00Z'), v: 101 }] };
  expect(rebuildState(value, { before: '2026-12-02' })).toMatchObject({ changed: false, added: 0 });
});

test('rebuild excludes the current day unless settlement is explicitly allowed', () => {
  const value = { equity: [], intraday: [{ t: Date.parse('2026-12-03T01:00:00Z'), v: 101 }] };
  expect(rebuildState(value, { today: '2026-12-03' })).toMatchObject({ changed: false, added: 0 });
  expect(rebuildState(value, { today: '2026-12-03', allowToday: true })).toMatchObject({ changed: true, added: 1 });
});

test('settled rebuild corrects legacy points, expires old pending orders and adds the closed day', async () => {
  const value = {
    cash: 90,
    positions: { '1.600000': { shares: 10, price: 10, mktValue: 100 } },
    pending: [{ id: 'old', t: Date.parse('2026-12-03T11:00:00+08:00'), side: 'B', secid: '1.600000', price: 1, shares: 10, frozen: 10 }],
    orders: [],
    trades: [],
    equity: [{ d: '2026-12-03', v: 100, calc: true }],
    intraday: [],
  };
  const result = await rebuildSettledState(value, {
    today: '2026-12-04', allowToday: true, expireThroughToday: true,
    resolveClose: async secid => secid === '1.000001'
      ? { '2026-12-04': 1 }
      : { '2026-12-03': 12, '2026-12-04': 13 },
  });
  expect(result).toMatchObject({ changed: true, expired: 1, settledDays: ['2026-12-03', '2026-12-04'] });
  expect(value.pending).toEqual([]);
  expect(value.orders[0]).toMatchObject({ status: '未成交', fee: 0 });
  expect(value.equity).toEqual([
    { d: '2026-12-03', v: 220, r: 120 / 220, calc: true, settled: true },
    { d: '2026-12-04', v: 230, r: 130 / 230, settled: true },
  ]);
});

test('doctor reports an isolated empty data directory as an actionable error', () => {
  const doctor = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'doctor.js'), '--json'], {
    encoding: 'utf8', env: { ...process.env, PANPANLE_DATA_DIR: path.join(__dirname, 'fixtures', 'missing-data') },
  });
  expect(doctor.status).toBe(1);
  expect(JSON.parse(doctor.stdout).summary.err).toBeGreaterThan(0);
});

test('equity command line tools expose help without scanning data', () => {
  for (const file of ['rebuild-equity.js', 'fix-equity-gap.js', 'equity-task.js']) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', file), '--help'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage:');
  }
});

test('Windows entrypoints call the current project scripts', () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '..');
  const start = fs.readFileSync(path.join(root, '启动行情.bat'), 'utf8');
  expect(start).toContain('server.js');
  const install = fs.readFileSync(path.join(root, '安装计划任务.bat'), 'utf8');
  const uninstall = fs.readFileSync(path.join(root, '卸载计划任务.bat'), 'utf8');
  expect(install).toContain('scripts\\install-equity-task.ps1');
  expect(install).toContain('-RunNow');
  expect(uninstall).toContain('scripts\\install-equity-task.ps1');
  expect(uninstall).toContain('-Uninstall');
  expect(fs.readFileSync(path.join(root, 'scripts', 'install-equity-task.ps1'), 'utf8')).toContain('[switch]$RunNow');
});

test('doctor and user report expose help without reading production data', () => {
  const doctor = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'doctor.js'), '--help'], { encoding: 'utf8' });
  expect(doctor.status).toBe(0);
  expect(doctor.stdout).toContain('Usage:');
  const report = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'user-report.js'), '--help'], { encoding: 'utf8' });
  expect(report.status).toBe(0);
  expect(report.stdout).toContain('Usage:');
});

test('data status reports prepared datasets and missing datasets explicitly', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-data-status-'));
  const offline = path.join(root, 'offline');
  const cache = path.join(root, 'cache');
  const market = path.join(root, 'market');
  const hadoop = path.join(root, 'hadoop');
  fs.mkdirSync(path.join(offline, 'topn'), { recursive: true });
  fs.writeFileSync(path.join(offline, 'daily_stats.json'), JSON.stringify({ range: ['20250101', '20250102'] }));
  fs.writeFileSync(path.join(offline, 'topn', '2025.json'), '{}');
  fs.mkdirSync(path.join(market, 'index-day'), { recursive: true });
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(market, 'hist-day.idx.json'), '{}');
  fs.writeFileSync(path.join(market, 'hist-day.bin'), 'fixture');
  const universe = {
    schemaVersion: 1,
    capturedAt: '2026-12-05T01:00:00.000Z',
    membershipCoverage: 'provider-complete',
    total: 1,
    securities: [{ market: 'SH', code: '600001', name: '样本', status: 'active', source: 'sina-sh' }],
  };
  const universeFile = path.join(cache, '.equity-universe.json');
  fs.writeFileSync(universeFile, JSON.stringify(universe));
  fs.mkdirSync(path.join(hadoop, 'year=2025'), { recursive: true });
  fs.writeFileSync(path.join(hadoop, 'year=2025', 'part-00000.csv'), 'fixture');
  fs.writeFileSync(path.join(hadoop, '_manifest.json'), JSON.stringify({ dataRange: ['20250101', '20250102'] }));
  const script = path.join(__dirname, '..', 'scripts', 'data-status.js');
  const env = { ...process.env, PANPANLE_CACHE_DIR: cache, PANPANLE_OFFLINE_DIR: offline,
    PANPANLE_MARKET_DATA_DIR: market, PANPANLE_HADOOP_INPUT_DIR: hadoop };
  const ready = spawnSync(process.execPath, [script, '--json'], { encoding: 'utf8', env });
  expect(ready.status).toBe(0);
  expect(JSON.parse(ready.stdout).summary.err).toBe(0);
  expect(JSON.parse(ready.stdout).items).toContainEqual(expect.objectContaining({
    level: 'ok', name: '证券名单缓存', detail: expect.stringContaining(universe.capturedAt),
  }));
  fs.writeFileSync(universeFile, JSON.stringify({ ...universe, membershipCoverage: 'partial' }));
  const invalidUniverse = spawnSync(process.execPath, [script, '--json'], { encoding: 'utf8', env });
  expect(invalidUniverse.status).toBe(1);
  expect(JSON.parse(invalidUniverse.stdout).items).toContainEqual(expect.objectContaining({
    level: 'err', name: '证券名单缓存',
  }));
  fs.writeFileSync(universeFile, JSON.stringify(universe));
  fs.rmSync(path.join(market, 'hist-day.bin'));
  const missing = spawnSync(process.execPath, [script, '--json'], { encoding: 'utf8', env });
  expect(missing.status).toBe(1);
  expect(JSON.parse(missing.stdout).summary.err).toBeGreaterThan(0);
  fs.rmSync(root, { recursive: true, force: true });
});
