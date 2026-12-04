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
