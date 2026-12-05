const { test, expect } = require('@playwright/test');
const { tradePerformance } = require('../backend/modules/trade-performance');

test('settled daily ranking ignores legacy estimated points and expired frozen cash', () => {
  const state = {
    cash: 643575.938,
    capital: 1000000,
    positions: { '0.002646': { shares: 20000, price: 6.18, mktValue: 123600 } },
    pending: [
      { t: Date.parse('2026-12-04T11:08:00+08:00'), side: 'B', frozen: 123232.032 },
      { t: Date.parse('2026-12-04T11:09:00+08:00'), side: 'B', frozen: 123432.084 },
    ],
    equity: [
      { d: '2026-12-02', v: 1013872.19 },
      { d: '2026-12-03', v: 1013840.054 },
      { d: '2026-12-04', v: 768575.94, calc: true },
    ],
  };
  const result = tradePerformance(state, Date.parse('2026-12-05T01:29:00+08:00'), { dayMode: 'settled' });
  expect(result.total).toBeCloseTo(1013840.054, 6);
  expect(result.frozen).toBe(0);
  expect(result.day).toBeCloseTo(0, 6);
});

test('live account performance keeps the existing current-total day basis', () => {
  const state = { cash: 98000, capital: 100000, positions: { '1.600000': { shares: 100, price: 20 } },
    pending: [{ side: 'B', price: 10, shares: 100, frozen: 1000 }],
    equity: [{ d: '2026-11-26', v: 95000 }, { d: '2026-11-27', v: 100000 }] };
  expect(tradePerformance(state, Date.parse('2026-11-29T16:01:00Z'))).toMatchObject({ day: 1, total: 101000 });
});
