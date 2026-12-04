const { test, expect } = require('@playwright/test');
const { createMarketLight } = require('../backend/modules/market-overview-light');
const { marketBreadth } = require('../backend/modules/market-overview');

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
