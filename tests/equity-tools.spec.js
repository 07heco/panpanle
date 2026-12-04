const { test, expect } = require('@playwright/test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { rebuildState, beijingDate } = require('../backend/modules/equity-rebuild');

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

test('doctor and user report expose help without reading production data', () => {
  const doctor = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'doctor.js'), '--help'], { encoding: 'utf8' });
  expect(doctor.status).toBe(0);
  expect(doctor.stdout).toContain('Usage:');
  const report = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'user-report.js'), '--help'], { encoding: 'utf8' });
  expect(report.status).toBe(0);
  expect(report.stdout).toContain('Usage:');
});
