const { createHash } = require('node:crypto');
const { test, expect } = require('./fixtures');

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
