const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket, authenticatePage, candles } = require('./fixtures');

test('the intraday chart shows dated auction points and clears them when switching symbols', async ({ page, request, appUrl }) => {
  await page.clock.install({ time: new Date('2026-12-01T01:45:00Z') });
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.route('**/api/trends?*', route => {
    const query = new URL(route.request().url()).searchParams;
    const makePoint = (time, price) => ({ time, price, avg: price, volume: 10 });
    const live = makePoint('2026-12-01 09:30:00', 10);
    const auction = makePoint('2026-12-01 09:25:00', 9.9);
    const stale = makePoint('2026-11-30 09:25:00', 14);
    const list = query.get('secid') === '1.600000' ? [stale, auction, live] : [stale, live];
    return route.fulfill({ json: { code: 0, preClose: 10, list } });
  });
  await page.goto(appUrl + '/?secid=1.600000');
  await page.locator('#period-tabs button[data-mode="trends"]').click();
  await expect(page.locator('#trends-auction')).toHaveText('开盘集合竞价');
  expect(await page.evaluate(() => ChartMod.trendsData.list.map(point => point.rel))).toEqual([-5, 0]);
  await page.evaluate(() => App.selectSymbol('0.000001', '深圳样本'));
  await expect(page.locator('#trends-auction')).toHaveText('暂无当日竞价数据');
  await page.evaluate(() => App.selectSymbol('0.920001', '北交所样本'));
  await expect.poll(() => page.evaluate(() => [ChartMod.secid, ChartMod.trendsData?.list?.length])).toEqual(['0.920001', 1]);
});

test('an existing stock deep link opens the chart and a double click opens its historical intraday chart', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/?secid=1.600519&name=%E6%B5%8B%E8%AF%95%E8%82%A1');
  await page.waitForFunction(() => typeof ChartMod !== 'undefined');
  await expect.poll(() => page.evaluate(() => ChartMod.lastKline?.length)).toBe(candles.length);
  expect(await page.evaluate(() => ({ view: App.view, symbol: App.secid }))).toEqual({
    view: 'analysis',
    symbol: '1.600519',
  });
  await expect(page.getByRole('link', { name: '个股讨论' })).toHaveAttribute('href', '/community/?secid=1.600519');

  const point = await page.evaluate(() => {
    const candle = ChartMod.lastKline[5];
    const { x, y } = ChartMod.chart.convertToPixel(
      { timestamp: candle.timestamp, value: candle.close }, { paneId: 'candle_pane', absolute: true },
    );
    const rect = document.getElementById('chart-container').getBoundingClientRect();
    return { x: rect.left + x, y: rect.top + y };
  });
  await expect(page.locator('#draw-brush .ds-color.active')).toBeVisible();
  await page.mouse.move(point.x, point.y);
  await page.mouse.dblclick(point.x, point.y);
  await expect.poll(() => page.evaluate(() => ChartMod.minlineDate)).toBe('2026-11-23');
  await expect(page.locator('#minline-back')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => ChartMod.mode)).toBe('kline');

  await page.evaluate(() => App.selectSymbol('0.000001', '另一只股票'));
  await expect.poll(() => page.evaluate(() => ChartMod.secid)).toBe('0.000001');
});

test('the existing login API and page restore a saved paper-trading account', async ({ page, request, appUrl }) => {
  const user = 'baseline_trader';
  const password = 'test-only-password';
  const hash = createHash('sha256').update(password).digest('hex');
  const post = async (pathname, data) => (await request.post(appUrl + pathname, { data })).json();
  const registered = await post('/api/user/register', { user, hash });
  expect(registered).toMatchObject({ code: 0, user });

  const state = { cash: 54321, positions: {}, trades: [], equity: [] };
  expect(await post('/api/trade/state', { token: registered.token, state })).toEqual({ code: 0 });
  await useFixedMarket(page);
  await page.goto(appUrl + '/account/?panel=login&returnTo=' + encodeURIComponent('/terminal/?view=user'));
  await expect(page.locator('#login-user')).toBeVisible();
  await page.locator('#login-user').fill(user);
  await page.locator('#login-pwd').fill(password);
  await page.locator('#login-submit').click();
  await expect(page).toHaveURL(appUrl + '/terminal/?view=user');
  await expect(page.locator('#user-session')).toContainText(user);
  await expect.poll(() => page.evaluate(() => Trade.state.cash)).toBe(54321);
  await page.reload();
  await page.waitForFunction(() => typeof UserMod !== 'undefined' && typeof Trade !== 'undefined');
  await expect.poll(() => page.evaluate(() => [UserMod.current(), Trade.state.cash])).toEqual([user, 54321]);
});
test('the equity chart draws dynamic capital guides and bottom date labels', async ({ page, request, appUrl }) => {
  const user = 'equity_guides';
  const password = 'equity-guides-password';
  const hash = createHash('sha256').update(password).digest('hex');
  const account = await (await request.post(appUrl + '/api/user/register', { data: { user, hash } })).json();
  expect(account.code).toBe(0);
  const state = {
    cash: 1000000, positions: {}, trades: [], orders: [], pending: [],
    equity: [
      { d: '2026-12-01', v: 860000 },
      { d: '2026-12-02', v: 1000000 },
      { d: '2026-12-03', v: 1460000 },
      { d: '2026-12-04', v: 1510000 },
    ],
  };
  expect(await (await request.post(appUrl + '/api/trade/state', { data: { token: account.token, state } })).json()).toEqual({ code: 0 });
  await page.addInitScript(token => {
    localStorage.setItem('tdx_token', token);
    const proto = CanvasRenderingContext2D.prototype;
    const originalDash = proto.setLineDash;
    const originalFill = proto.fillText;
    proto.setLineDash = function (values) {
      if (this.canvas?.id === 'equity-canvas') {
        (window.__equityDraw || (window.__equityDraw = { dashes: [], texts: [] })).dashes.push({ values: [...values], color: this.strokeStyle });
      }
      return originalDash.call(this, values);
    };
    proto.fillText = function (text, x, y) {
      if (this.canvas?.id === 'equity-canvas') {
        (window.__equityDraw || (window.__equityDraw = { dashes: [], texts: [] })).texts.push({ text: String(text), x, y, height: this.canvas.height / (window.devicePixelRatio || 1) });
      }
      return originalFill.call(this, text, x, y);
    };
  }, account.token);
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=trade');
  await page.waitForFunction(() => typeof Trade !== 'undefined' && typeof Trade.drawEquity === 'function');
  const draw = await page.evaluate(equity => {
    document.getElementById('equity-canvas')?.remove();
    const parent = document.createElement('div');
    parent.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:360px;display:block;';
    Object.defineProperties(parent, { clientWidth: { value: 640 }, clientHeight: { value: 360 } });
    const canvas = document.createElement('canvas');
    canvas.id = 'equity-canvas';
    parent.appendChild(canvas);
    document.body.appendChild(parent);
    const draw = { dashes: [], texts: [] };
    const context = {
      setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      setLineDash(values) { draw.dashes.push({ values: [...values], color: this.strokeStyle }); },
      fillText(text, x, y) { draw.texts.push({ text: String(text), x, y, height: 336 }); },
      set strokeStyle(value) { this._strokeStyle = value; },
      get strokeStyle() { return this._strokeStyle; },
    };
    canvas.getContext = () => context;
    Trade.state.equity = equity;
    Trade.drawEquity();
    return draw;
  }, state.equity);
  expect(draw.dashes).toContainEqual({ values: [7, 5], color: '#f3c64e' });
  expect(draw.dashes.filter(item => item.values.join(',') === '5,5')).toEqual([
    { values: [5, 5], color: 'rgba(255,255,255,.38)' },
    { values: [5, 5], color: 'rgba(255,255,255,.38)' },
  ]);
  expect(draw.texts.map(item => item.text)).toEqual(expect.arrayContaining(['100W', '150W', '90W']));
  expect(draw.texts.filter(item => /^2026-12-0[14]$/.test(item.text)).every(item => item.y >= item.height - 30)).toBe(true);
});

test('login help explains the configured server data and unsupported password recovery', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=trade');
  const note = page.locator('.txl-note');
  await expect(note).toContainText('当前服务端配置的数据目录');
  await expect(note).toContainText('同一服务端');
  await expect(note).not.toContainText('tdx-app/data');

  await page.getByRole('button', { name: '密码找回说明' }).click();
  await expect(page.locator('#um-toast')).toContainText('当前版本不支持找回密码');
  await expect(page.locator('#um-toast')).toContainText('原账号数据不会迁移');
});

test('login icons and password feedback stay accessible and consistent', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?view=user&panel=trade');

  const logo = page.locator('.txl-logo');
  await expect(logo).toHaveAttribute('src', '/assets/panpanle.ico');
  await expect(logo).toHaveAttribute('alt', '');
  await expect.poll(() => logo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);

  const icons = page.locator('.txl-ico');
  await expect(icons).toHaveCount(2);
  await expect(icons.nth(0)).toHaveAttribute('aria-hidden', 'true');
  await expect(icons.nth(1)).toHaveAttribute('aria-hidden', 'true');
  await expect(icons.nth(0).locator('use')).toHaveAttribute('href', '/icons/navigation.svg#user-round');
  await expect(icons.nth(1).locator('use')).toHaveAttribute('href', '/icons/account.svg#key-round');

  const password = page.locator('#login-pwd');
  const toggle = page.locator('#login-eye');
  await expect(page.getByRole('button', { name: '显示密码' })).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle.locator('use')).toHaveAttribute('href', '/icons/account.svg#eye');
  await toggle.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: '隐藏密码' })).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle.locator('use')).toHaveAttribute('href', '/icons/account.svg#eye-off');

  const message = page.locator('#login-msg');
  await expect(message).toHaveAttribute('role', 'status');
  await expect(message).toHaveAttribute('aria-live', 'polite');
  await page.locator('#login-user').fill('missing_login_user');
  await password.fill('test-password');
  await page.locator('#login-submit').click();
  await expect(message).toContainText('用户不存在');
});
test('the existing data center loads the published summary and opens a stock', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  const date = '20261127';
  const summary = require('./fixtures/offline/daily_stats.json');
  const day = summary.dates.find(row => row[0] === date);
  await page.route('**/data/offline/daily_stats.json?*', route =>
    route.fulfill({ json: { ...summary, dates: [day] } }));
  await page.goto(appUrl + '/terminal/');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '数据中心' }).click();
  const row = page.locator('#dc-top tbody tr[data-code]').first();
  await expect(row).toBeVisible();
  const code = await row.getAttribute('data-code');
  await row.click();
  // The sample gainers include a Beijing Stock Exchange code.
  expect(code).toMatch(/^92/);
  await expect.poll(() => page.evaluate(() => [App.view, App.secid])).toEqual(['analysis', '0.' + code]);
});

test('classic history runs its ranking on first click and preserves custom SQL', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  const dates = ['2026-11-05', '2026-11-06'];
  const presetQueries = [];
  const customQueries = [];
  let coverage = [2, 1, 1, dates[0], '2006-01-04', dates[1]];
  let oldServiceAvailable = true;
  await page.route('**/api/hist/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    const responses = {
      '/api/hist/meta': { dates, first: dates[0], last: dates[1], n_dates: 2, source: 'mysql' },
      '/api/hist/inds': { inds: [] },
      '/api/hist/day': { date: searchParams.get('date'), total: 0, rows: [] },
      '/api/hist/names': {},
    };
    if (pathname !== '/api/hist/sql') return route.fulfill({ json: responses[pathname] });
    const sql = searchParams.get('q');
    if (sql.startsWith('SELECT COUNT(*)')) return route.fulfill({
      json: oldServiceAvailable ? { rows: [coverage] } : { error: '历史服务未响应' },
    });
    if (sql.startsWith('WITH period AS')) {
      presetQueries.push(sql);
      const rows = coverage[1] ? [[1, '主板', '000017', '示例股', '制造业', 1]] : [];
      return route.fulfill({
        json: oldServiceAvailable
          ? { cols: ['排名', '板块', '代码', '名称', '行业', '涨停天数'], rows, ms: 20 }
          : { error: '历史服务未响应' },
      });
    }
    customQueries.push(sql);
    return route.fulfill({ json: { cols: ['value'], rows: [[42]], ms: 1 } });
  });
  await page.goto(appUrl + '/terminal/?view=hist');
  await expect(page.locator('#hh-status-body')).toContainText('MySQL 日线');
  expect(presetQueries).toHaveLength(0);

  const coverageStatus = page.locator('#hh-sql-coverage');
  const result = page.locator('#hh-sql-out');
  await page.locator('#hh-sql-run').click();
  await expect(result.getByRole('cell', { name: '000017' })).toBeVisible();
  await expect(coverageStatus).toContainText('最后一天为 2026-11-05');
  await expect(coverageStatus).toContainText('1 个交易日的前复权价存在缺失');
  expect(presetQueries[0]).toContain("date >= '2026-11-05' AND date <= '2026-11-06'");

  coverage = [1, 0, 1, null, '2006-01-04', dates[1]];
  await page.locator('#hh-d1').fill(dates[1]);
  await expect(result).toContainText('无匹配记录');
  await expect(coverageStatus).toContainText('没有可用于统计的前复权价');

  oldServiceAvailable = false;
  await page.locator('#hh-n').fill('20');
  await page.locator('#hh-n').press('Tab');
  await expect(page.locator('#hh-sql-info')).toContainText('历史服务未响应');
  await expect(coverageStatus).toContainText('暂时无法核对前复权数据覆盖范围');

  await page.locator('#hh-sql-toggle').click();
  const custom = '  SELECT 42 AS value\n';
  await page.locator('#hh-sql-text').fill(custom);
  await page.locator('#hh-sql-run').click();
  await expect(result.getByRole('cell', { name: '42' })).toBeVisible();
  await expect(coverageStatus).toHaveText('自定义 SQL 查询旧 SQLite 历史库。');
  expect(customQueries).toEqual([custom]);
});
