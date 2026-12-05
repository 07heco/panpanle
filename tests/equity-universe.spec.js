const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createEquityUniverse, normalizeListedEquity } = require('../backend/modules/equity-universe');

function provider(name, market, rows, options = {}) {
  const pageSize = options.pageSize || 2;
  return {
    name,
    market,
    pageSize,
    count: async () => options.reported ?? rows.length,
    fetchPage: async (pageNumber, size) => {
      if (options.fetchPage) return options.fetchPage(pageNumber, size);
      return rows.slice((pageNumber - 1) * size, pageNumber * size);
    },
    normalize: raw => options.normalize ? options.normalize(raw) : raw,
  };
}

function stock(market, code, name, source) {
  return { market, code, name, status: 'active', source };
}

test('normalizes public source rows with market-specific A-share codes', () => {
  expect(normalizeListedEquity({ market: 'SH', code: '600001', name: '沪市样本', source: 'sina-sh' }))
    .toEqual(stock('SH', '600001', '沪市样本', 'sina-sh'));
  expect(normalizeListedEquity({ market: 'SZ', code: '000001', name: '深市样本', source: 'sina-sz' }))
    .toEqual(stock('SZ', '000001', '深市样本', 'sina-sz'));
  expect(normalizeListedEquity({ market: 'BJ', code: '920001', name: '北交所样本', source: 'xueqiu-bj' }))
    .toEqual(stock('BJ', '920001', '北交所样本', 'xueqiu-bj'));
  expect(() => normalizeListedEquity({ market: 'SH', code: '000001', name: '错误市场', source: 'sina-sh' }))
    .toThrow('证券代码与市场不匹配');
});

async function makeTempDirectory() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'equity-universe-'));
}

test('normalizes, merges and stably sorts securities by market and code', async () => {
  const root = await makeTempDirectory();
  try {
    const universe = createEquityUniverse({
      providers: [
        provider('sina-sz', 'SZ', [stock('SZ', '000002', '万科A', 'sina-sz'), stock('SZ', '000001', '平安银行', 'sina-sz')]),
        provider('sina-sh', 'SH', [stock('SH', '600001', '邯郸钢铁', 'sina-sh'), stock('SH', '000001', '沪市同码样本', 'sina-sh')]),
        provider('xueqiu-bj', 'BJ', [stock('BJ', '920001', '北交所样本', 'xueqiu-bj')]),
      ],
      cacheFile: path.join(root, '.equity-universe.json'),
      now: () => Date.parse('2026-12-05T01:00:00.000Z'),
    });

    const result = await universe.refresh();

    expect(result.membershipCoverage).toBe('provider-complete');
    expect(result.snapshot.securities.map(row => `${row.market}:${row.code}`)).toEqual([
      'SH:000001', 'SH:600001', 'SZ:000001', 'SZ:000002', 'BJ:920001',
    ]);
    expect(result.snapshot.authority).toMatchObject({ verified: false });
    expect(result.snapshot.sourceCounts.map(row => [row.name, row.reported, row.received, row.unique])).toEqual([
      ['sina-sh', 2, 2, 2], ['sina-sz', 2, 2, 2], ['xueqiu-bj', 1, 1, 1],
    ]);
    expect(universe.list({ market: 'SZ', offset: 0, limit: 1 }).list).toEqual([
      stock('SZ', '000001', '平安银行', 'sina-sz'),
    ]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('does not publish mismatched, invalid or duplicate source records', async () => {
  const root = await makeTempDirectory();
  try {
    const cacheFile = path.join(root, '.equity-universe.json');
    const complete = createEquityUniverse({
      providers: [provider('sina-sh', 'SH', [stock('SH', '600001', '有效样本', 'sina-sh')])],
      cacheFile,
    });
    const original = (await complete.refresh()).snapshot;

    const cases = [
      provider('sina-sh', 'SH', [stock('SH', '600002', '数量不符', 'sina-sh')], { reported: 2 }),
      provider('sina-sh', 'SH', [stock('SH', '6A0002', '代码无效', 'sina-sh')]),
      provider('sina-sh', 'SH', [stock('SH', '600002', '重复样本', 'sina-sh'), stock('SH', '600002', '重复样本', 'sina-sh')]),
    ];

    for (const input of cases) {
      const universe = createEquityUniverse({ providers: [input], cacheFile });
      const result = await universe.refresh();
      expect(result.membershipCoverage).toBe('stale');
      expect(result.snapshot.securities).toEqual(original.securities);
      expect(JSON.parse(await fs.readFile(cacheFile, 'utf8')).securities).toEqual(original.securities);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('rejects a short middle page and a changing provider count', async () => {
  const root = await makeTempDirectory();
  try {
    const shortPage = provider('sina-sh', 'SH', [
      stock('SH', '600001', '样本一', 'sina-sh'),
      stock('SH', '600002', '样本二', 'sina-sh'),
      stock('SH', '600003', '样本三', 'sina-sh'),
      stock('SH', '600004', '样本四', 'sina-sh'),
      stock('SH', '600005', '样本五', 'sina-sh'),
    ], { fetchPage: async pageNumber => pageNumber === 2 ? [stock('SH', '600003', '样本三', 'sina-sh')] : [
      stock('SH', '600001', '样本一', 'sina-sh'), stock('SH', '600002', '样本二', 'sina-sh'),
    ] });
    const changedCount = provider('sina-sz', 'SZ', [stock('SZ', '000001', '样本一', 'sina-sz')]);
    let countCalls = 0;
    changedCount.count = async () => ++countCalls === 1 ? 1 : 2;

    for (const input of [shortPage, changedCount]) {
      const universe = createEquityUniverse({ providers: [input], cacheFile: path.join(root, `${input.name}.json`) });
      const result = await universe.refresh();
      expect(result.membershipCoverage).toBe('partial');
      expect(result.snapshot).toBeNull();
      expect(await fs.readdir(root)).toEqual(expect.not.arrayContaining([`${input.name}.json`]));
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('retries failed pages with a concurrency limit of four', async () => {
  const root = await makeTempDirectory();
  try {
    let active = 0;
    let maximum = 0;
    let failedOnce = false;
    const rows = Array.from({ length: 10 }, (_, index) => stock('SH', String(600000 + index), `样本${index}`, 'sina-sh'));
    const input = provider('sina-sh', 'SH', rows, {
      pageSize: 1,
      fetchPage: async pageNumber => {
        active++;
        maximum = Math.max(maximum, active);
        await new Promise(resolve => setTimeout(resolve, 3));
        active--;
        if (pageNumber === 3 && !failedOnce) {
          failedOnce = true;
          throw new Error('temporary failure');
        }
        return [rows[pageNumber - 1]];
      },
    });
    const universe = createEquityUniverse({
      providers: [input],
      cacheFile: path.join(root, '.equity-universe.json'),
      wait: async () => {},
    });

    const result = await universe.refresh();

    expect(result.membershipCoverage).toBe('provider-complete');
    expect(result.snapshot.total).toBe(10);
    expect(maximum).toBeLessThanOrEqual(4);
    expect(failedOnce).toBe(true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('loads the last valid cache and keeps it when a later refresh fails', async () => {
  const root = await makeTempDirectory();
  try {
    const cacheFile = path.join(root, '.equity-universe.json');
    const first = createEquityUniverse({
      providers: [provider('sina-sh', 'SH', [stock('SH', '600001', '旧名单', 'sina-sh')])],
      cacheFile,
    });
    const oldSnapshot = (await first.refresh()).snapshot;
    await fs.writeFile(path.join(root, '.equity-universe.json.interrupted'), '{');

    const restarted = createEquityUniverse({
      providers: [{ name: 'sina-sh', market: 'SH', count: async () => { throw new Error('offline'); }, fetchPage: async () => [], normalize: row => row }],
      cacheFile,
    });
    expect(await restarted.load()).toEqual(oldSnapshot);
    const result = await restarted.refresh();

    expect(result.membershipCoverage).toBe('stale');
    expect(result.snapshot).toEqual(oldSnapshot);
    expect(restarted.status()).toMatchObject({ stale: true, total: 1, capturedAt: oldSnapshot.capturedAt });
    expect(JSON.parse(await fs.readFile(cacheFile, 'utf8'))).toEqual(oldSnapshot);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('replaces a stale local snapshot after its providers recover', async () => {
  const root = await makeTempDirectory();
  try {
    let unavailable = false;
    let rows = [stock('SH', '600001', '旧名单', 'sina-sh')];
    let now = Date.parse('2026-12-05T01:00:00.000Z');
    const input = {
      name: 'sina-sh',
      market: 'SH',
      pageSize: 2,
      count: async () => {
        if (unavailable) throw new Error('offline');
        return rows.length;
      },
      fetchPage: async (pageNumber, pageSize) => rows.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      normalize: value => value,
    };
    const universe = createEquityUniverse({
      providers: [input],
      cacheFile: path.join(root, '.equity-universe.json'),
      now: () => now,
    });

    const initial = await universe.refresh();
    expect(initial.snapshot.securities.map(item => item.code)).toEqual(['600001']);

    unavailable = true;
    const failed = await universe.refresh();
    expect(failed.membershipCoverage).toBe('stale');
    expect(failed.snapshot.securities.map(item => item.code)).toEqual(['600001']);

    unavailable = false;
    rows = [
      stock('SH', '600001', '旧名单', 'sina-sh'),
      stock('SH', '600002', '新增名单', 'sina-sh'),
    ];
    now += 1000;
    const recovered = await universe.refresh();
    expect(recovered.membershipCoverage).toBe('provider-complete');
    expect(recovered.snapshot.securities.map(item => item.code)).toEqual(['600001', '600002']);
    expect(universe.status()).toMatchObject({ membershipCoverage: 'provider-complete', stale: false, total: 2 });
    expect(JSON.parse(await fs.readFile(path.join(root, '.equity-universe.json'), 'utf8')).total).toBe(2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('reports partial coverage for a missing or invalid cache', async () => {
  const root = await makeTempDirectory();
  try {
    const cacheFile = path.join(root, '.equity-universe.json');
    await fs.writeFile(cacheFile, '{');
    const universe = createEquityUniverse({
      providers: [{ name: 'sina-sh', market: 'SH', count: async () => { throw new Error('offline'); }, fetchPage: async () => [], normalize: row => row }],
      cacheFile,
    });

    expect(await universe.load()).toBeNull();
    const result = await universe.refresh();

    expect(result.membershipCoverage).toBe('partial');
    expect(result.snapshot).toBeNull();
    expect(universe.status()).toMatchObject({ membershipCoverage: 'partial', stale: false, total: 0 });
    expect(await fs.readFile(cacheFile, 'utf8')).toBe('{');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
