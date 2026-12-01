const { test, expect, useFixedMarket } = require('./fixtures');

test('a watchlist over 50 stocks updates both batches and retains data when one fails', async ({ page, appUrl }) => {
  const ids = Array.from({ length: 60 }, (_, index) => '1.' + (600100 + index));
  await useFixedMarket(page);
  await page.addInitScript(secids => {
    localStorage.setItem('tdx_boards', JSON.stringify([
      { id: 'default', name: '自选股', stocks: secids.map(s => ({ s })) },
    ]));
  }, ids);
  let partialFailure = false;
  const sizes = [];
  await page.route('**/api/watchlist-ex?**', route => {
    const secids = new URL(route.request().url()).searchParams.get('secids').split(',');
    sizes.push(secids.length);
    if (partialFailure && secids.includes(ids.at(-1))) return route.abort();
    return route.fulfill({ json: {
      code: 0,
      map: Object.fromEntries(secids.map(secid => [
        secid, { name: secid, price: partialFailure ? 77.77 : 88.88, pct: 1 },
      ])),
    } });
  });
  await page.goto(appUrl + '/terminal/?secid=1.600100');
  const first = page.locator('#watchlist-table tr[data-secid="' + ids[0] + '"]');
  const last = page.locator('#watchlist-table tr[data-secid="' + ids.at(-1) + '"]');
  await expect(last).toContainText('88.88');
  expect(sizes).toEqual(expect.arrayContaining([50, 10]));
  expect(sizes.every(size => size <= 50)).toBe(true);
  partialFailure = true;
  await page.evaluate(() => App.renderWatchlist());
  await expect(first).toContainText('77.77');
  await expect(last).toContainText('88.88');
});

test('the screener applies zero bounds and discloses the candidates it actually scanned', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.route('**/api/list?**', route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('pz') !== '200') return route.fallback();
    expect(query.get('fid')).toBe('f12');
    if (query.get('pn') === '2') return route.abort();
    const list = query.get('pn') === '1' ? [
      { f2: 10, f3: -1, f12: '600101', f13: 1, f14: '下跌股票' },
      { f2: 10, f3: 0, f12: '600102', f13: 1, f14: '平盘股票' },
      { f2: 10, f3: 1, f12: '600103', f13: 1, f14: '上涨股票' },
      { f2: 10, f3: null, f12: '600104', f13: 1, f14: '缺少涨跌幅' },
    ] : [{ f2: 10, f3: 0, f12: '600102', f13: 1, f14: '平盘股票' }];
    return route.fulfill({ json: { code: 0, list } });
  });
  await page.goto(appUrl + '/terminal/');
  await page.locator('#qb-switch button[data-kind="screener"], button[data-kind="screener"]').first().click();
  const minimum = page.locator('#sc-pct-min');
  const maximum = page.locator('#sc-pct-max');
  const run = page.locator('#screener-run');
  const rows = page.locator('#screener-table tbody tr[data-code]');
  await minimum.fill('0');
  await maximum.fill('0');
  await run.click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('平盘股票');
  await expect(page.locator('#screener-table tfoot')).toContainText('实际扫描 4 只');
  await expect(page.locator('#screener-table tfoot')).toContainText('部分分页获取失败');
  await minimum.clear();
  await maximum.clear();
  await run.click();
  await expect(rows).toHaveCount(4);
});
