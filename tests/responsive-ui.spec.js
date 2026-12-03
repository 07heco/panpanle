const { test, expect, useFixedMarket } = require('./fixtures');

test('navigation icons and links remain usable across both layout boundaries', async ({ page, appUrl }) => {
  await useFixedMarket(page);
  const nav = page.getByRole('navigation', { name: '主导航' });
  const home = page.locator('#topbar').getByRole('link', { name: '盘盘乐', exact: true });
  const logo = home.locator('img');
  for (const route of ['/', '/terminal/']) {
    await page.goto(appUrl + route);
    await expect(nav.getByRole('link', { name: '行情报价' })).toHaveAttribute('aria-current', 'page');
    for (const width of [320, 760, 761, 820, 900, 901, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(logo).toBeVisible();
      await expect.poll(() => logo.evaluate(image => {
        const logoBounds = image.getBoundingClientRect();
        const searchBounds = document.getElementById('search-input').getBoundingClientRect();
        return image.complete && image.naturalWidth > 0 && logoBounds.width > 0
          && logoBounds.left >= 0 && logoBounds.right < searchBounds.left;
      }), `Logo on ${route} @ ${width}px`).toBe(true);
      const count = width <= 760 ? 5 : 8;
      const links = nav.locator('a:visible');
      await expect(links, `${route} @ ${width}px`).toHaveCount(count);
      await expect.poll(() => links.evaluateAll(items => items.filter(link => {
        const icon = link.querySelector('svg[aria-hidden="true"] use');
        const shape = icon?.getBBox();
        const rect = link.getBoundingClientRect();
        return shape?.width > 0 && shape.height > 0
          && link.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }).length), `${route} @ ${width}px`).toBe(count);
      expect(await nav.evaluate(el => el.scrollWidth - el.clientWidth), `${route} @ ${width}px`).toBeLessThanOrEqual(1);
    }
  }
  await page.setViewportSize({ width: 1024, height: 360 });
  const community = nav.getByRole('link', { name: '社区', exact: true });
  await community.focus();
  await expect(community).toBeInViewport({ ratio: 1 });

  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await expect(nav.getByRole('link', { name: '个股分析' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: '行情报价' })).not.toHaveAttribute('aria-current', 'page');
});

test('phones reach the community from Market while keeping the five-item bottom bar', async ({ page, appUrl }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await useFixedMarket(page);
  const nav = page.getByRole('navigation', { name: '主导航' });
  await page.goto(appUrl + '/terminal/');
  const market = nav.getByRole('link', { name: '市场概览' });
  await market.click();
  await page.locator('.market-head').getByRole('link', { name: '社区', exact: true }).click({ timeout: 3500 });
  await expect(page).toHaveURL(/\/community\/$/);
  await expect(nav.locator('a:visible')).toHaveCount(5);
  await expect(market).toHaveAttribute('data-section-current', '');
  await page.locator('#user-back-btn').click();
  await expect(page).toHaveURL(/\/market\/$/);
});

test('phone navigation fits every entry and indicator settings stay usable', async ({ page, appUrl }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await expect(page.locator('.terminal-status')).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: '主导航' });
  await expect(nav).toBeHidden();
  await expect(page.locator('#stock-buy')).toBeVisible();
  await page.locator('#stock-back').click();
  await expect(nav).toBeVisible();
  for (const target of await nav.locator('a:visible, button:visible').all()) {
    await expect(target).toBeInViewport({ ratio: 1 });
    await expect.poll(() => target.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), await target.innerText()).toBe(true);
  }
  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await page.locator('#spd-open').click();
  await expect(page.locator('#spd-detail')).toBeVisible();
  await expect(page.locator('#spd-ok')).toBeInViewport({ ratio: 1 });
  await page.locator('#spd-cancel').click();
  await expect(page.locator('#spd')).toBeHidden();
});
