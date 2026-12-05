const { test, expect } = require('@playwright/test');
const express = require('express');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMarketLight, isTradingSession } = require('../backend/modules/market-overview-light');
const { marketBreadth, mountMarketOverview } = require('../backend/modules/market-overview');

test('continuous trading session starts at 09:30 and ends at 15:00', () => {
  const at = value => new Date(`2026-12-07T${value}+08:00`);
  expect(isTradingSession(at('09:29:59'))).toBe(false);
  expect(isTradingSession(at('09:30:00'))).toBe(true);
  expect(isTradingSession(at('11:30:00'))).toBe(false);
  expect(isTradingSession(at('12:59:59'))).toBe(false);
  expect(isTradingSession(at('13:00:00'))).toBe(true);
  expect(isTradingSession(at('15:00:00'))).toBe(false);
  expect(isTradingSession(new Date('2026-12-06T09:30:00+08:00'))).toBe(false);
});

test('closed overview serves the latest saved close snapshot without fetching live quotes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-market-overview-'));
  const snapshotFile = path.join(root, 'cache', 'close.json');
  const app = express();
  let now = Date.parse('2026-12-07T13:05:00+08:00');
  let liveCalls = 0;
  const rows = { '1.600001': { price: 10, pct: 1, name: '样本股' } };
  mountMarketOverview(app, () => ({ name: 'fixture', rows, ts: now, dataTs: now, listed: 1, complete: true }),
    () => null, async () => { liveCalls++; return { name: 'light', rows, ts: now, dataTs: now, listed: 1, complete: true }; },
    { snapshotFile, now: () => now });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/market/overview`;
    const live = await (await fetch(url)).json();
    expect(live).toMatchObject({ code: 0, total: 1, source: 'light' });
    expect(liveCalls).toBe(1);
    now = Date.parse('2026-12-07T15:30:00+08:00');
    const closed = await (await fetch(url)).json();
    expect(closed).toMatchObject({ code: 0, total: 1, source: 'snapshot', snapshot: true });
    expect(liveCalls).toBe(1);
    expect(fs.existsSync(snapshotFile)).toBe(true);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('light overview batches the full symbol list and reports complete coverage', async () => {
  const entries = Array.from({ length: 3001 }, (_, index) => ({ code: String(100000 + index) }));
  let calls = 0;
  const light = createMarketLight({
    getEntries: () => entries,
    fetchBatch: async batch => {
      calls++;
      return { rows: batch.map(({ code }) => ({ code, name: '样本股', price: 10, pct: 1, quoteTime: 1700000000000 })) };
    },
    session: () => false,
    now: () => 1700000001000,
  });
  const result = await light.get();
  expect(result).toMatchObject({ name: 'light', total: 3001, listed: 3001, complete: true, dataTs: 1700000000000 });
  expect(marketBreadth(result.rows)).toMatchObject({ total: 3001, up: 3001, flat: 0, down: 0 });
  expect(calls).toBe(4);
  expect(await light.get()).toBe(result);
});

test('light overview rejects a partial market result instead of returning a small sample', async () => {
  const light = createMarketLight({
    getEntries: () => Array.from({ length: 3000 }, (_, index) => ({ code: String(100000 + index) })),
    fetchBatch: async batch => ({ rows: batch.slice(0, 10).map(({ code }) => ({ code, name: '样本股', price: 10, pct: 1 })) }),
    session: () => false,
  });
  await expect(light.get()).rejects.toThrow('轻量行情覆盖不足');
});
