const { test, expect, useFixedMarket, authenticatePage } = require('./fixtures');

test('the data center URL and legacy page display the same summary and ordered ranks', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.goto(appUrl + '/?view=offline&date=20251112');
  const legacyTop = page.locator('#dc-top tbody tr[data-code]');
  await expect(legacyTop.first()).toBeVisible();
  const extractRanks = rows => rows.evaluateAll(elements => elements.map(row => {
    const cells = Array.from(row.cells, cell => cell.textContent.trim());
    return cells;
  }));
  const legacyStats = await page.locator('#dc-stats .dc-v').allTextContents();
  const legacyRanks = await Promise.all([
    extractRanks(legacyTop),
    extractRanks(page.locator('#dc-bottom tbody tr[data-code]')),
  ]);
  await expect(page.locator('.dc-sub')).toHaveCount(0);
  await expect(page.locator('#dc-new-link')).toHaveCount(0);

  await page.goto(appUrl + '/data-center/?date=20251112');
  await expect(page).toHaveURL(/\/data-center\/\?date=20251112$/);
  const tops = page.getByRole('region', { name: '涨幅榜', exact: true }).locator('tbody tr');
  const bottoms = page.getByRole('region', { name: '跌幅榜', exact: true }).locator('tbody tr');
  await expect(tops).toHaveCount(legacyRanks[0].length);
  const values = rows => rows.evaluateAll(elements => elements.map(row =>
    Array.from(row.cells, cell => cell.textContent.trim())));
  expect(await page.locator('#dc-stats .dc-v').allTextContents()).toEqual(legacyStats);
  expect(await values(tops)).toEqual(legacyRanks[0]);
  expect(await values(bottoms)).toEqual(legacyRanks[1]);
  await page.goto(appUrl + '/?view=offline&date=20251112');
  await expect(page.locator('#offline-view')).toBeVisible();
  await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
  await page.reload();
  await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
  await page.goBack();
  await expect(page.locator('#dc-date-label')).toHaveText('2025-11-12');
});

test('the mobile data center supports date picking, tabular browsing and stock navigation', async ({ page, request, appUrl }) => {
  await useFixedMarket(page);
  await authenticatePage(page, request, appUrl);
  await page.setViewportSize({ width: 360, height: 800 });
  const yearRequests = [];
  page.on('request', request => {
    const match = /\/data\/offline\/topn\/(\d{4})\.json/.exec(request.url());
    if (match) yearRequests.push(match[1]);
  });
  await page.goto(appUrl + '/data-center/?date=20251112');
  const picker = page.locator('#dc-date-label');
  await expect(picker).toHaveText('2025-11-12');
  const top = page.getByRole('region', { name: '涨幅榜', exact: true });
  await expect(top.locator('tbody tr').first()).toBeVisible();
  expect(yearRequests).toEqual(['2025']);
  await page.getByRole('button', { name: /更早/ }).click();
  await expect(picker).toHaveText('2025-11-11');
  expect(yearRequests).toEqual(['2025']);

  await picker.click();
  const pickerPanel = page.locator('#dc-calendar');
  await expect(pickerPanel).toBeVisible();
  const dateCell = pickerPanel.locator('[data-date="20251112"]');
  await dateCell.click();
  await expect(picker).toHaveText('2025-11-12');
  await expect(top.locator('tbody tr').first()).toBeVisible();
  expect(yearRequests).toEqual(['2025']);
  await top.locator('tr[data-code="920344"]').getByText('920344').click();
  await page.waitForFunction(() => typeof App !== 'undefined' && App.view === 'analysis');
  expect(await page.evaluate(() => App.secid)).toBe('0.920344');
  await page.keyboard.press('Escape');
  await expect(picker).toBeVisible();
  await expect(picker).toHaveText('2025-11-12');
});

test('a failed year slice is shown and can be fetched again', async ({ page, request, appUrl }) => {
  await authenticatePage(page, request, appUrl);
  let fail = true;
  await page.route('**/data/offline/topn/2025.json?*', async route => {
    if (fail) {
      fail = false;
      await route.fulfill({ status: 503, body: 'unavailable' });
    } else {
      await route.continue();
    }
  });
  await page.goto(appUrl + '/data-center/?date=20251112');
  await expect(page.locator('#dc-foot[role=alert]')).toContainText('2025 年榜单加载失败');
  await page.getByRole('button', { name: '刷新榜单' }).click();
  await expect(page.getByRole('region', { name: '涨幅榜', exact: true }).locator('tbody tr').first()).toBeVisible();
  await expect(page.locator('#dc-foot[role=alert]')).toHaveCount(0);
});
