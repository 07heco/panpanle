const { test, expect } = require('@playwright/test');
const { replayAt, calculatePoint, calculateSeries, matchBenchmark } = require('../backend/modules/asset-intraday');
const { test: appTest, expect: appExpect } = require('./fixtures');
const crypto = require('node:crypto');

test('minute replay reverses later buys and sells using their fees', () => {
  const state = {
    cash: 895,
    positions: {},
    trades: [
      { t: 200, side: 'B', secid: '1.600000', price: 10, shares: 10, fee: 5 },
      { t: 300, side: 'S', secid: '1.600000', price: 11, shares: 10, fee: 5 },
    ],
  };
  expect(replayAt(state, 250)).toEqual({ cash: 790, shares: { '1.600000': 10 } });
  expect(replayAt(state, 350)).toEqual({ cash: 895, shares: {} });
});

test('asset points identify missing held-stock prices instead of estimating them', () => {
  const state = { cash: 100, positions: { '0.000001': { shares: 10 } }, trades: [] };
  expect(calculatePoint(state, {}, 1000)).toEqual({ t: 1000, partial: true, missing: ['0.000001'] });
  expect(calculatePoint(state, { '0.000001': 12 }, 1000)).toEqual({ t: 1000, v: 220, r: 120 / 220, partial: false });
});

test('equity points include frozen cash from pending buy orders', () => {
  const state = { cash: 800, positions: {}, pending: [{ side: 'B', frozen: 200 }], trades: [] };
  expect(calculatePoint(state, {}, 1000)).toEqual({ t: 1000, v: 1000, r: 0, partial: false });
});

test('series joins minute prices and benchmark values by timestamp', () => {
  const state = { cash: 50, positions: { '1.600000': { shares: 5 } }, trades: [] };
  const quotes = { '1.600000': [{ t: 1000, price: 10 }, { t: 2000, price: 11 }] };
  const points = calculateSeries(state, quotes);
  expect(points.map(point => point.v)).toEqual([100, 105]);
  expect(matchBenchmark(points, [{ t: 2000, v: 0.02 }, { t: 1000, v: 0.01 }]).map(point => point.benchmark)).toEqual([0.01, 0.02]);
});

appTest('asset intraday endpoint reads the current account state and returns a stable response', async ({ request, appUrl }) => {
  const hash = crypto.createHash('sha256').update('asset-endpoint-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '分钟曲线用户', hash } })).json();
  const result = await (await request.post(appUrl + '/api/asset-intraday', { data: { token: registered.token, day: '2026-12-03' } })).json();
  appExpect(result.code).toBe(0);
  appExpect(result.source).toBe('server');
  appExpect(Array.isArray(result.points)).toBe(true);
});
