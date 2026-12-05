const { test, expect } = require('@playwright/test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const script = path.join(__dirname, '..', 'scripts', 'equity-history-coverage.py');

function makeSnapshot(securities) {
  return {
    schemaVersion: 1,
    capturedAt: '2026-12-05T01:00:00.000Z',
    membershipCoverage: 'provider-complete',
    authority: { verified: false, source: null, checkedAt: null },
    sourceCounts: [],
    total: securities.length,
    securities,
  };
}

function writeBars(folder, bars) {
  const index = {};
  const blocks = [];
  let offset = 0;
  for (const { code, raw, days } of bars) {
    index[code] = [offset, days.length, raw];
    for (const day of days) {
      const block = Buffer.alloc(24);
      block.writeUInt32LE(Number(day), 0);
      block.writeInt32LE(10000, 4);
      block.writeInt32LE(10200, 8);
      block.writeInt32LE(10400, 12);
      block.writeInt32LE(9800, 16);
      block.writeFloatLE(1000, 20);
      blocks.push(block);
      offset += block.length;
    }
  }
  fs.writeFileSync(path.join(folder, 'hist-day.idx.json'), JSON.stringify(index));
  fs.writeFileSync(path.join(folder, 'hist-day.bin'), Buffer.concat(blocks));
}

function runReport(root, extraArgs = []) {
  return spawnSync(process.env.PYTHON || 'python', [
    script,
    '--universe', path.join(root, '.equity-universe.json'),
    '--market-data', path.join(root, 'market-data'),
    ...extraArgs,
  ], { encoding: 'utf8' });
}

test('local history coverage reports per-market gaps, adjustments, and date ranges', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'equity-history-coverage-'));
  try {
    const securities = [
      { market: 'SH', code: '600001', name: '沪市样本', status: 'active', source: 'sina-sh' },
      { market: 'SH', code: '600002', name: '沪市有历史样本', status: 'active', source: 'sina-sh' },
      { market: 'SZ', code: '000001', name: '深市样本', status: 'active', source: 'sina-sz' },
      { market: 'BJ', code: '920001', name: '北交所样本', status: 'active', source: 'xueqiu-bj' },
    ];
    fs.writeFileSync(path.join(root, '.equity-universe.json'), JSON.stringify(makeSnapshot(securities)));
    const marketData = path.join(root, 'market-data');
    fs.mkdirSync(marketData);
    writeBars(marketData, [
      { code: '600001', raw: 0, days: ['20250102', '20250104'] },
      { code: '600002', raw: 0, days: ['20250103'] },
      { code: '000001', raw: 1, days: ['20250103'] },
      { code: '600099', raw: 0, days: ['20250103'] },
    ]);

    const result = runReport(root, ['--from-date', '2025-01-03', '--to-date', '2025-01-03']);

    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      mode: 'local-file-coverage',
      requestedRange: { from: '2025-01-03', to: '2025-01-03' },
      extraIndexSecurities: ['600099'],
    });
    expect(report.summary).toEqual({ listed: 4, withHistory: 2, missing: 2, extraIndex: 1 });
    expect(report.markets).toEqual([
      { market: 'SH', listed: 2, withHistory: 1, missing: 1, missingCodes: ['600001'], extraIndex: 1, extraIndexCodes: ['600099'], records: 1, adjustments: [
        { adjustment: 'qfq', securities: 1, records: 1, from: '2025-01-03', to: '2025-01-03' },
      ] },
      { market: 'SZ', listed: 1, withHistory: 1, missing: 0, missingCodes: [], extraIndex: 0, extraIndexCodes: [], records: 1, adjustments: [
        { adjustment: 'raw', securities: 1, records: 1, from: '2025-01-03', to: '2025-01-03' },
      ] },
      { market: 'BJ', listed: 1, withHistory: 0, missing: 1, missingCodes: ['920001'], extraIndex: 0, extraIndexCodes: [], records: 0, adjustments: [] },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('local history coverage rejects duplicate and incomplete membership snapshots', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'equity-history-coverage-'));
  try {
    const marketData = path.join(root, 'market-data');
    fs.mkdirSync(marketData);
    writeBars(marketData, []);
    const duplicate = { market: 'SH', code: '600001', name: '重复证券', status: 'active', source: 'sina-sh' };
    fs.writeFileSync(path.join(root, '.equity-universe.json'), JSON.stringify(makeSnapshot([duplicate, duplicate])));
    expect(runReport(root).status).toBe(1);

    const partial = makeSnapshot([duplicate]);
    partial.membershipCoverage = 'partial';
    fs.writeFileSync(path.join(root, '.equity-universe.json'), JSON.stringify(partial));
    expect(runReport(root).status).toBe(1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
