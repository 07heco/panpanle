const { createHash } = require('node:crypto');
const { test, expect } = require('./fixtures');
const { tradePerformance } = require('../backend/modules/trade-performance');

test('returns respect Beijing Monday, frozen cash and account privacy', async ({ request, page, appUrl }) => {
  const ledger = { cash: 98000, capital: 100000, positions: { '1.600000': { shares: 100, price: 20, name: '我的样本' } },
    pending: [{ secid: '1.600000', side: 'B', price: 10, shares: 100, frozen: 1000 }],
    equity: [{ d: '2026-11-26', v: 95000 }, { d: '2026-11-27', v: 100000 }] };
  expect(tradePerformance(ledger, Date.parse('2026-11-29T16:01:00Z'))).toMatchObject({ day: 1, week: 1, all: 1, total: 101000 });
  const hash = createHash('sha256').update('temporary-only-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/' + route, { data })).json();
  const owner = (await post('user/register', { user: '榜单本人', hash })).token;
  const other = (await post('user/register', { user: '榜单另一个', hash })).token;
  await post('trade/state', { token: owner, state: ledger });
  const saved = (await post('trade/getstate', { token: owner, performance: true })).performance;
  expect(await post('user/rank/list', { token: owner })).toMatchObject({ list: [expect.objectContaining({
    me: true, total: saved.total, day: saved.day, week: saved.week, positions: ledger.positions,
  })] });
  const others = (await post('user/rank/list', { token: other })).list;
  expect(others.find(row => row.total === 101000)).not.toHaveProperty('positions');
  expect(others.some(row => row.me)).toBe(false);
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), owner);
  await page.goto(appUrl + '/returns/');
  await expect(page.getByRole('cell', { name: '101,000.00' })).toBeVisible();
  await page.getByText('我的持仓明细', { exact: true }).click();
  await expect(page.getByText(/我的样本/)).toBeVisible();
});

test('profiles and scoped community actions use the same account and validate attachments', async ({ request, appUrl, page }) => {
  const hash = createHash('sha256').update('temporary-only-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const owner = (await post('register', { user: '社区甲方', hash })).token;
  const reader = (await post('register', { user: '社区乙方', hash })).token;
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/4gNnAAAAAElFTkSuQmCC';
  expect(await post('community/upload', { token: owner, data: 'data:image/png;base64,aGVsbG8=' })).toMatchObject({ code: 1 });
  const upload = await post('community/upload', { token: owner, data: 'data:image/png;base64,' + image });
  expect(upload.code).toBe(0);
  expect(await post('profile/save', { token: reader, nickname: '乙方', avatar: upload.url })).toMatchObject({ code: 1 });
  expect(await post('profile/save', { token: owner, nickname: '样本昵称', avatar: upload.url, birthday: '2025-02-29' })).toMatchObject({ code: 1 });
  expect(await post('profile/save', { token: owner, nickname: '样本昵称', avatar: upload.url, birthday: '2000-02-29' })).toMatchObject({ code: 0 });
  expect(await post('profile/get', { token: reader })).toEqual({ code: 0, profile: {} });

  const board = { scope: 'stock', key: '1.600000' };
  const published = await post('community/post', { token: owner, ...board, text: '<b>纯文本正文</b>', images: [upload.url] });
  expect(published.code).toBe(0);
  expect(await post('community/list', { token: reader, scope: 'all' })).toEqual({ code: 0, posts: [] });
  expect(await post('community/list', board)).toMatchObject({ code: 1 });
  expect(await post('community/like', { token: reader, ...board, postId: published.post.id, liked: true })).toMatchObject({ code: 0, likes: 1 });
  expect(await post('community/comment', { token: reader, ...board, postId: published.post.id, text: '样本评论' })).toMatchObject({ code: 0 });
  expect(await post('community/list', { token: owner, ...board })).toMatchObject({
    posts: [{ nickname: '样本昵称', likes: 1, liked: false, comments: [{ text: '样本评论' }] }],
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), reader);
  await page.goto(appUrl + '/community/?secid=1.600000');
  const article = page.locator('article');
  await expect(article.getByText('<b>纯文本正文</b>', { exact: true })).toBeVisible();
  await expect(article.getByText('样本评论')).toBeVisible();
  await expect(article.getByRole('button', { name: '点赞 1' })).toHaveAttribute('aria-pressed', 'true');
  await article.getByRole('button', { name: '点赞 1' }).click();
  await expect(article.getByRole('button', { name: '点赞 0' })).toBeVisible();
  await page.getByLabel('范围').selectOption('all');
  await expect(page.getByText('当前范围暂无帖子。')).toBeVisible();
});
