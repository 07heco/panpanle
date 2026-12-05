const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

test('watchlist marks zero-volume quotes only during continuous trading hours', async ({ page, request, appUrl }) => {
  const token = await authenticatePage(page, request, appUrl);
  await request.post(appUrl + '/api/watchlist/state', { data: {
    token, revision: 0,
    boards: [{ id: 'default', name: '自选股', stocks: [{ s: '1.600001', n: '零成交股' }] }],
  } });
  await useFixedMarket(page);
  await page.clock.install({ time: new Date('2026-12-03T02:00:00Z') });
  await page.route('**/api/watchlist-ex?**', route => route.fulfill({ json: { code: 0, map: {
    '1.600001': { code: '600001', name: '零成交股', price: 10, prevClose: 10, pct: 0, volume: 0, amount: 0 },
  } } }));
  await page.goto(appUrl + '/terminal/');
  const row = page.locator('#watchlist-table tr[data-secid="1.600001"]');
  await expect(row).toHaveClass(/is-halted/);
  await expect(row.locator('.halt-tag')).toHaveText('停');
  await expect(row.locator('td[title="停牌中"]')).toHaveCount(8);

  await page.clock.setSystemTime(new Date('2026-12-03T08:00:00Z'));
  await page.evaluate(() => App.renderWatchlist());
  await expect(row).not.toHaveClass(/is-halted/);
  await expect(row.locator('.halt-tag')).toHaveCount(0);
  await expect(row).toContainText('10.00');
});
