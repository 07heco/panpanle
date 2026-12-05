const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');

test('cross-day pending orders become historical unfilled orders and release holds', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('cross-day-order-password').digest('hex');
  const user = 'cross_day_orders';
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user, hash } })).json();
  const oldTime = Date.parse('2026-12-04T11:08:00+08:00');
  const state = {
    cash: 9000,
    capital: 10000,
    positions: {
      '1.600000': { name: '样本股', shares: 1000, cost: 10, price: 10, mktValue: 10000, frozen: 100 },
    },
    orders: [],
    pending: [
      { id: 'B-old', t: oldTime, side: 'B', secid: '0.000001', name: '买入样本', price: 5, shares: 100, frozen: 501, status: '排队中' },
      { id: 'S-old', t: oldTime + 1000, side: 'S', secid: '1.600000', name: '样本股', price: 10, shares: 100, status: '排队中' },
    ],
    trades: [],
    equity: [],
    intraday: [],
  };
  expect(await (await request.post(appUrl + '/api/trade/state', { data: { token: registered.token, state } })).json()).toEqual({ code: 0 });
  await page.clock.install({ time: new Date('2026-12-05T01:29:00+08:00') });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=orders');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await expect.poll(() => page.evaluate(() => Trade.state.pending.length)).toBe(0);
  await expect.poll(() => page.evaluate(() => Trade.state.orders.length)).toBe(2);

  await expect(page.locator('#orders-table tbody')).toContainText('暂无记录');
  await page.locator('#order-subtabs button[data-opage="histOrders"]').click();
  await expect(page.locator('#orders-table tbody')).toContainText('未成交');
  await expect(page.locator('#orders-table tbody')).toContainText('0.00');
  await expect(page.locator('#orders-table tbody')).toContainText('12/4 11:08');

  const saved = await (await request.post(appUrl + '/api/trade/getstate', { data: { token: registered.token, versioned: true } })).json();
  expect(saved.state.pending).toEqual([]);
  expect(saved.state.cash).toBe(9501);
  expect(saved.state.positions['1.600000'].frozen).toBe(0);
  expect(saved.state.orders.map(order => order.status)).toEqual(['未成交', '未成交']);
});

test('historical orders fall back to Chinese names and matching trade fees', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('history-display-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: 'history_display', hash } })).json();
  const t = Date.parse('2026-12-04T11:08:00+08:00');
  const state = {
    cash: 9381.86,
    capital: 10000,
    positions: { '0.002646': { name: '天佑德酒', shares: 100, cost: 6, price: 6.18, mktValue: 618 } },
    orders: [{ t, side: 'B', secid: '0.002646', name: '002646', price: 6.18, shares: 100, status: '已成交' }],
    trades: [{ t, side: 'B', secid: '0.002646', name: '002646', price: 6.18, shares: 100, fee: 5.01 }],
    pending: [],
    equity: [],
    intraday: [],
  };
  await request.post(appUrl + '/api/trade/state', { data: { token: registered.token, state } });
  await page.clock.install({ time: new Date('2026-12-05T09:00:00+08:00') });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=orders');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && Trade.sync.session?.ready);
  await page.locator('#order-subtabs button[data-opage="histOrders"]').click();
  await expect(page.locator('#orders-table tbody')).toContainText('天佑德酒');
  await expect(page.locator('#orders-table tbody')).toContainText('5.01');
  await page.locator('#order-subtabs button[data-opage="histTrades"]').click();
  await expect(page.locator('#orders-table tbody')).toContainText('天佑德酒');
});
