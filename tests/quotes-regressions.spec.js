const { test, expect, useFixedMarket } = require('./fixtures');

test('a desktop cold start renders basic quotes while expanded fields are still loading', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.route('**/api/qb-snapshot', route => route.fulfill({ json: { code: 1 } }));
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0, total: 1, list: [{ f12: '600000', f13: 1, f14: '冷启动样本', f2: 12, f3: 1 }],
  } }));
  await page.route('**/api/sectors?*', route => route.fulfill({ json: {
    code: 0, list: [{ code: 'BK1000', name: '回退板块', pct: 2, count: 1 }],
  } }));
  let release;
  await page.route('**/api/watchlist-ex?*', route => {
    if (new URL(route.request().url()).searchParams.get('secids') !== '1.600000') return route.fallback();
    release = () => route.fulfill({ json: { code: 0, map: { '1.600000': { name: '迟到行情', price: 13 } } } });
  });
  await page.goto(appUrl + '/terminal/');
  await expect.poll(() => Boolean(release)).toBe(true);
  await expect(page.locator('#qb-table').getByText('冷启动样本')).toBeVisible();
  await page.getByRole('button', { name: '板块', exact: true }).click();
  await expect(page.locator('#qb-table').getByText('回退板块')).toBeVisible();
  await release();
  await expect(page.locator('#qb-table').getByText('迟到行情')).toHaveCount(0);
  await expect(page.locator('#qb-table').getByText('回退板块')).toBeVisible();
});

test('quote rankings share the quote table and keep scope on phone', async ({ page, appUrl }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await useFixedMarket(page);
  await page.route('**/api/list?*', route => {
    const query = new URL(route.request().url()).searchParams;
    const selected = query.get('fs') === 'm:0+t:81+s:2048' && query.get('fid') === 'f6';
    return route.fulfill({ json: { code: 0, total: 1, list: [
      selected ? { f12: '920001', f13: 0, f14: '北交所样本', f2: 10, f3: 5, f6: 100000 }
        : { f12: '600000', f13: 1, f14: '沪市样本', f2: 12, f3: 1 },
    ] } });
  });
  await page.goto(appUrl + '/terminal/');
  await page.getByRole('button', { name: '个股排行榜', exact: true }).click();
  const rank = page.locator('#qb-table');
  await expect(rank.getByText('沪市样本')).toBeVisible();
  await page.locator('#qb-rank-market').selectOption({ label: '北交所' });
  await page.locator('#qb-rank-metric').selectOption({ label: '成交额榜' });
  await expect(rank.getByText('北交所样本')).toBeVisible();
  await rank.getByText('北交所样本').click();
  await expect(page.locator('#chart-stage')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#qb-rank-market')).toHaveValue('m:0+t:81+s:2048');
  await expect(rank.getByText('北交所样本')).toBeVisible();
  await page.locator('#qb-back').click();
  await expect(page.locator('#qb-rank-market')).toBeHidden();
});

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
