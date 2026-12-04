const { test, expect } = require('@playwright/test');
const { createEquityScheduler } = require('../backend/modules/equity-scheduler');

test('equity scheduler runs once after close and skips the same day', async () => {
  let calls = 0;
  const scheduler = createEquityScheduler({ state: {}, now: () => new Date('2026-12-03T08:10:00Z'), rebuild: async () => { calls += 1; return []; } });
  expect((await scheduler.tick()).skipped).toBe(false);
  expect((await scheduler.tick()).skipped).toBe(true);
  expect(calls).toBe(1);
});

test('equity scheduler skips weekends and pre-close calls', async () => {
  const scheduler = createEquityScheduler({ state: {}, now: () => new Date('2026-12-05T08:00:00Z'), rebuild: async () => [] });
  expect((await scheduler.tick()).skipped).toBe(true);
});

test('equity scheduler respects a process lock and records failures', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'equity-lock-'));
  const lock = path.join(root, 'run.lock');
  fs.writeFileSync(lock, 'busy');
  const logs = [];
  const scheduler = createEquityScheduler({ state: {}, lockPath: lock, now: () => new Date('2026-12-03T08:10:00Z'), rebuild: async () => { throw new Error('failure'); }, log: entry => logs.push(entry) });
  expect((await scheduler.tick()).reason).toBe('locked');
  fs.unlinkSync(lock);
  expect((await scheduler.tick()).error).toBe('failure');
  expect(logs).toHaveLength(1);
});

test('equity scheduler recovers a stale process lock', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'equity-stale-lock-'));
  const lock = path.join(root, 'run.lock');
  fs.writeFileSync(lock, 'orphan');
  fs.utimesSync(lock, new Date(0), new Date(0));
  let calls = 0;
  const scheduler = createEquityScheduler({ state: {}, lockPath: lock, lockStaleMs: 1000, now: () => new Date('2026-12-03T08:10:00Z'), rebuild: async () => { calls += 1; return []; } });
  expect((await scheduler.tick()).skipped).toBe(false);
  expect(calls).toBe(1);
});
