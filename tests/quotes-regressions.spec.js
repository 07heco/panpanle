const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

test.beforeEach(async ({ page, request, appUrl }) => {
  await authenticatePage(page, request, appUrl);
});

test('background quote batches prioritize visible or active securities without changing membership', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/');
  await expect.poll(() => page.evaluate(() => typeof QuoteBoard !== 'undefined')).toBe(true);
  const result = await page.evaluate(() => {
    const chunks = [['1.a', '1.b'], ['1.c', '1.d'], ['1.e', '1.f']];
    const ordered = QuoteBoard.orderBackgroundChunks(chunks, new Set(['1.e']));
    return { ordered, same: ordered.flat().sort().join(',') === chunks.flat().sort().join(',') };
  });
  expect(result.ordered[0]).toEqual(['1.e', '1.f']);
  expect(result.same).toBe(true);
});

test('stale snapshot enrichment pauses outside the quote view and resumes on return', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  const secids = Array.from({ length: 300 }, (_, index) => '1.' + String(600000 + index));
  const rows = Object.fromEntries(secids.map((secid, index) => [secid, { code: secid.slice(2), name: '刷新样本 ' + index, price: 10, pct: 0 }]));
  await page.route('**/api/qb-snapshot', route => route.fulfill({ json: {
    code: 0, fresh: false, complete: true, total: secids.length, secids, rows,
  } }));
  let calls = 0;
  const releaseBatches = [];
  const foregroundRequests = new Set();
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (['/api/quote', '/api/trends', '/api/orderbook', '/api/details', '/api/stock-boards'].includes(pathname)) foregroundRequests.add(pathname);
  });
  await page.route('**/api/watchlist-ex?**', async route => {
    calls += 1;
    if (calls <= 4) await new Promise(resolve => releaseBatches.push(resolve));
    const requested = new URL(route.request().url()).searchParams.get('secids').split(',');
    await route.fulfill({ json: { code: 0, map: Object.fromEntries(requested.map(secid => [secid, { price: 11 }])) } });
  });
  await page.goto(appUrl + '/terminal/');
  await expect.poll(() => calls).toBe(4);
  await page.locator('#qb-vb-body tr[data-secid] .quote-stock-link').first().click();
  await expect(page.locator('#chart-stage')).toBeVisible();
  await expect.poll(() => foregroundRequests.has('/api/stock-boards')).toBe(true);
  expect(foregroundRequests).toEqual(new Set(['/api/quote', '/api/orderbook', '/api/details', '/api/stock-boards']));
  releaseBatches.splice(0).forEach(resolve => resolve());
  await expect.poll(() => page.evaluate(() => QuoteBoard.qbSnapshotRefreshing)).toBe(false);
  expect(calls).toBe(4);
  await page.evaluate(() => setView('quote'));
  await expect.poll(() => calls).toBeGreaterThan(4);
});

test('short and retried pages preserve every eligible quote and cache only verified coverage', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  const listing = Array.from({ length: 250 }, (_, i) => ({
    f12: String(600000 + i), f13: 1, f14: '行情样本 ' + i, f2: 12, f3: 1,
  }));
  const pages = [];
  let failed = false;
  await page.route('**/api/qb-snapshot', route => route.fulfill({ json: { code: 1 } }));
  await page.route('**/api/list?*', route => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('fid') !== 'f12') return route.fallback();
    const number = Number(q.get('pn'));
    pages.push(number);
    if (number === 2 && !failed) {
      failed = true;
      return route.fulfill({ json: { code: 1 } });
    }
    const start = number === 1 ? 21 : (number - 1) * 100;
    const list = listing.slice(start, number * 100);
    if (number === 3) list.push(listing[150]);
    return route.fulfill({ json: { code: 0, total: 250, list, pagination: {
      source: 'eastmoney', nextPage: number < 3 ? number + 1 : null, complete: number === 3,
    } } });
  });
  await page.goto(appUrl + '/terminal/');
  const status = page.locator('#qb-more');
  await expect(status).toContainText('229 只', { timeout: 15000 });
  expect(pages).toEqual([1, 2, 2, 3]);
  await expect(status).toContainText('已加载全部');
  await page.reload();
  await expect(status).toContainText('已加载全部 229 只');
  expect(pages).toEqual([1, 2, 2, 3]);
});

test('requests with a partial provider never claim complete coverage after reloading', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  let calls = 0;
  await page.route('**/api/qb-snapshot', route => route.fulfill({ json: { code: 1 } }));
  await page.route('**/api/list?*', route => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('fid') !== 'f12') return route.fallback();
    calls++;
    return route.fulfill({ json: { code: 0, total: 1, list: [
      { f12: '920001', f13: 0, f14: '部分行情样本', f2: 12, f3: 1 },
    ], pagination: { source: 'tx+xueqiu', nextPage: null, complete: false } } });
  });
  await page.goto(appUrl + '/terminal/');
  await expect(page.locator('#qb-table')).toContainText('部分行情样本');
  await expect(page.locator('#qb-more')).toContainText('部分行情');
  await page.reload();
  await expect.poll(() => calls).toBe(2);
  await expect(page.locator('#qb-more')).toContainText('部分行情');
});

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

test('基础行情栏目回到横向表格起点且重复点击不继续偏移', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.route('**/api/qb-snapshot', route => route.fulfill({ json: { code: 1 } }));
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0, total: 1, list: [{ f12: '600000', f13: 1, f14: '栏目定位样本', f2: 12, f3: 1 }],
  } }));
  await page.goto(appUrl + '/terminal/');
  const wrap = page.locator('#qb-wrap');
  const groups = page.locator('#qb-groups');
  await expect(groups.getByRole('button', { name: '基本面', exact: true })).toBeVisible();
  await groups.getByRole('button', { name: '基本面', exact: true }).click();
  await expect.poll(() => wrap.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await groups.getByRole('button', { name: '基础行情', exact: true }).click();
  await expect.poll(() => wrap.evaluate(element => element.scrollLeft)).toBe(0);
  await groups.getByRole('button', { name: '基础行情', exact: true }).click();
  await expect.poll(() => wrap.evaluate(element => element.scrollLeft)).toBe(0);
});

test('the all-market board keeps listed securities without a usable quote', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.route('**/api/qb-snapshot', route => route.fulfill({ json: { code: 1 } }));
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0,
    source: 'sina+xueqiu',
    total: 4,
    membershipCoverage: 'provider-complete',
    list: [
      { f12: '600001', f13: 1, f14: '无报价样本', f2: null, f3: null, status: 'active' },
      { f12: '600002', f13: 1, f14: '零价样本', f2: 0, f3: 0, status: 'active' },
      { f12: '600003', f13: 1, f14: '正常报价样本', f2: 12, f3: 1, status: 'active' },
      { f12: '600004', f13: 1, f14: '无效样本', f2: 8, f3: 1, status: 'inactive' },
    ],
    pagination: { source: 'sina+xueqiu', nextPage: null, complete: true, version: '2026-12-05T01:00:00.000Z' },
  } }));

  await page.goto(appUrl + '/terminal/');

  const rows = page.locator('#qb-table tbody tr[data-secid]');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: '无报价样本' }).locator('td').nth(2)).toHaveText('--');
  await expect(rows.filter({ hasText: '零价样本' }).locator('td').nth(2)).toHaveText('--');
  await expect(rows.filter({ hasText: '正常报价样本' }).locator('td').nth(2)).toHaveText('12.00');
  await expect(page.locator('#qb-coverage')).toHaveText('名单 公开来源分页已校验 · 报价可用 1/3');

  await page.reload();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: '无报价样本' })).toHaveCount(1);
  await expect(page.locator('#qb-coverage')).toHaveText('名单 公开来源分页已校验 · 报价可用 1/3');

  await page.setViewportSize({ width: 390, height: 844 });
  const coverageBounds = await page.locator('#qb-coverage').evaluate(element => {
    const { left, right } = element.getBoundingClientRect();
    return { left, right, viewportWidth: window.innerWidth };
  });
  expect(coverageBounds.left).toBeGreaterThanOrEqual(0);
  expect(coverageBounds.right).toBeLessThanOrEqual(coverageBounds.viewportWidth);
});

test('quote rankings move the wide table to the bottom panel and keep scope on return', async ({ page, appUrl }) => {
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
  const rank = page.locator('#rank-wide-host #qb-table');
  await expect(rank.getByText('沪市样本')).toBeVisible();
  await page.locator('#quote-rank-size').click();
  await expect(page.locator('body')).toHaveClass(/quote-ranking-compact/);
  await page.locator('#quote-rank-size').click();
  await expect(page.locator('body')).not.toHaveClass(/quote-ranking-compact/);
  await page.locator('#rank-scope button').filter({ hasText: '北交所' }).click();
  await page.getByRole('button', { name: '成交额榜' }).click();
  await expect(rank.getByText('北交所样本')).toBeVisible();
  await rank.getByText('北交所样本').click();
  await expect(page.locator('#chart-stage')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#rank-scope button.active')).toContainText('北交所');
  await expect(rank.getByText('北交所样本')).toBeVisible();
  await page.locator('#rank-back').click();
  await expect(page.locator('#quote-board #qb-table')).toBeVisible();
  await expect(page.locator('#rank-wide-host')).toBeHidden();
});

test('ranking scope labels identify keyboard shortcuts instead of stock counts', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.route('**/api/list?*', route => route.fulfill({ json: {
    code: 0, total: 1, list: [{ f12: '600000', f13: 1, f14: '沪市样本', f2: 12, f3: 1 }],
  } }));
  await page.goto(appUrl + '/terminal/');
  await page.getByRole('button', { name: '个股排行榜', exact: true }).click();
  await expect(page.locator('.rank-hint')).toHaveText('快捷键：输入数字后按回车切换');
  await expect(page.locator('#rank-scope button').filter({ hasText: '全部A股' }).locator('.kbd')).toHaveAttribute('aria-label', '快捷键 6');
  await page.keyboard.type('6');
  await page.keyboard.press('Enter');
  await expect(page.locator('#rank-scope button.active')).toContainText('全部A股');
});

test('a watchlist over 50 stocks updates both batches and retains data when one fails', async ({ page, request, appUrl }) => {
  const ids = Array.from({ length: 60 }, (_, index) => '1.' + (600100 + index));
  const token = await authenticatePage(page, request, appUrl);
  await request.post(appUrl + '/api/watchlist/state', { data: {
    token, revision: 0,
    boards: [{ id: 'default', name: '自选股', stocks: ids.map(s => ({ s })) }],
  } });
  await useFixedMarket(page);
  let partialFailure = false;
  const sizes = [];
  await page.route('**/api/watchlist-ex?**', route => {
    const secids = new URL(route.request().url()).searchParams.get('secids').split(',');
    sizes.push(secids.length);
    if (partialFailure && secids.includes(ids.at(-1))) return route.abort();
    return route.fulfill({ json: {
      code: 0,
      map: Object.fromEntries(secids.map(secid => [
        secid, { name: secid, price: partialFailure ? 77.77 : 88.88, pct: 1, volume: 100, amount: 888800 },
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
