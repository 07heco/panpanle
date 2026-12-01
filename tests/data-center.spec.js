const { test, expect, useFixedMarket } = require('./fixtures');

test('the Vue page and legacy page display the same summary and ordered ranks', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.goto(appUrl + '/?view=offline&date=20251112');
  const legacyTop = page.locator('#dc-top tbody tr[data-code]');
  await expect(legacyTop.first()).toBeVisible();
  const extractRanks = rows => rows.evaluateAll(elements => elements.map(row => {
    const cells = Array.from(row.cells, cell => cell.textContent.trim());
    return [cells[0], cells[1], cells[2], cells[7], ...cells.slice(3, 7), cells[8]];
  }));
  const legacyStats = await page.locator('#dc-stats .dc-v').allTextContents();
  const legacyRanks = await Promise.all([
    extractRanks(legacyTop),
    extractRanks(page.locator('#dc-bottom tbody tr[data-code]')),
  ]);

  await page.getByRole('link', { name: '新版数据中心' }).click();
  await expect(page).toHaveURL(/\/data-center\/\?date=20251112$/);
  const tops = page.getByRole('region', { name: '涨幅榜', exact: true }).locator('tbody tr');
  const bottoms = page.getByRole('region', { name: '跌幅榜', exact: true }).locator('tbody tr');
  await expect(tops).toHaveCount(legacyRanks[0].length);
  const values = rows => rows.evaluateAll(elements => elements.map(row =>
    Array.from(row.cells, cell => cell.textContent.trim())));
  expect(await page.locator('[data-stat] dd').allTextContents()).toEqual(legacyStats);
  expect(await values(tops)).toEqual(legacyRanks[0]);
  expect(await values(bottoms)).toEqual(legacyRanks[1]);
  await page.getByRole('link', { name: '旧版数据中心' }).click();
  await expect(page.locator('#offline-view')).toBeVisible();
  await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
  await page.reload();
  await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
  await page.goBack();
  await expect(page.getByRole('combobox', { name: '选择交易日' })).toHaveValue('2025-11-12');
});

test('the mobile data center supports date picking, tabular browsing and stock navigation', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  await page.setViewportSize({ width: 360, height: 800 });
  const yearRequests = [];
  page.on('request', request => {
    const match = /\/data\/offline\/topn\/(\d{4})\.json/.exec(request.url());
    if (match) yearRequests.push(match[1]);
  });
  await page.goto(appUrl + '/data-center/?date=20251112');
  const picker = page.getByRole('combobox', { name: '选择交易日' });
  await expect(picker).toHaveValue('2025-11-12');
  const top = page.getByRole('region', { name: '涨幅榜', exact: true });
  await expect(top.locator('tbody tr').first()).toBeVisible();
  expect(yearRequests).toEqual(['2025']);
  await page.getByRole('button', { name: /更早/ }).click();
  await expect(picker).toHaveValue('2025-11-11');
  expect(yearRequests).toEqual(['2025']);

  await picker.click();
  const pickerPanel = page.locator('.el-picker-panel');
  await expect(pickerPanel).toBeVisible();
  const dateCell = pickerPanel.getByText('12', { exact: true });
  await dateCell.click();
  await expect(picker).toHaveValue('2025-11-12');
  await expect(top.locator('tbody tr').first()).toBeVisible();
  expect(yearRequests).toEqual(['2025']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);

  const link = top.locator('tr[data-code="920344"] a');
  await expect(link).toHaveAttribute('href', /secid=0\.920344/);
  const href = await link.getAttribute('href');
  await link.click();
  await expect(page).toHaveURL(new URL(href, appUrl).href);
  await page.waitForFunction(() => typeof App !== 'undefined' && App.view === 'analysis');
  expect(await page.evaluate(() => App.secid)).toBe('0.920344');
  await page.goBack();
  await expect(picker).toHaveValue('2025-11-12');
});

test('a failed year slice is shown and can be fetched again', async ({ page, appUrl }) => {
  let fail = true;
  await page.route('**/data/offline/topn/2025.json', async route => {
    if (fail) {
      fail = false;
      await route.fulfill({ status: 503, body: 'unavailable' });
    } else {
      await route.continue();
    }
  });
  await page.goto(appUrl + '/data-center/?date=20251112');
  await expect(page.getByRole('alert').first()).toContainText('2025 年榜单加载失败');
  await page.getByRole('button', { name: '刷新' }).click();
  await expect(page.getByRole('region', { name: '涨幅榜', exact: true }).locator('tbody tr').first()).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
