const { createHash } = require('node:crypto');
const { test, expect, useFixedMarket } = require('./fixtures');
const { tradePerformance } = require('../backend/modules/trade-performance');

test('failed community writes are included in the account event log', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-audit-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区失败审计', hash } })).json();
  const failed = await (await request.post(appUrl + '/api/user/community/post', { data: { token: registered.token, text: '' } })).json();
  expect(failed.code).toBe(1);
  const events = await (await request.post(appUrl + '/api/user/events', { data: { token: registered.token, event: 'post' } })).json();
  expect(events.list.at(-1)).toMatchObject({ event: 'post', ok: false });
});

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
  const ownerRanks = (await post('user/rank/list', { token: owner })).list;
  const settledPerformance = tradePerformance(ledger, Date.now(), { dayMode: 'settled' });
  expect(ownerRanks.find(row => row.me)).toMatchObject({
    total: saved.total, day: settledPerformance.day, week: saved.week, positions: ledger.positions,
  });
  const others = (await post('user/rank/list', { token: other })).list;
  expect(others.every(row => !Object.hasOwn(row, 'positions'))).toBe(true);
  expect(others.some(row => row.me)).toBe(false);
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), owner);
  await useFixedMarket(page);
  await page.goto(appUrl + '/account/');
  await page.getByRole('region', { name: '账户服务' }).getByRole('link', { name: '收益排行榜' }).click();
  await expect(page).toHaveURL(/\/returns\/$/);
  await expect(page.getByLabel('第 1 名')).toHaveText('🥇');
  await expect(page.getByRole('cell', { name: '101,000.00' })).toBeVisible();
  await page.getByText('我的持仓明细', { exact: true }).click();
  await expect(page.locator('#returns-box').getByText(/我的样本/)).toBeVisible();
  await page.getByRole('button', { name: '周榜' }).click();
  await expect(page.getByRole('button', { name: '周榜' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '总榜' }).click();
  await page.locator('#user-back-btn').click();
  await expect(page.locator('#panel-account')).toBeVisible();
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
  await useFixedMarket(page);
  await page.goto(appUrl + '/terminal/?secid=1.600000');
  await page.getByRole('link', { name: '个股讨论' }).click();
  const article = page.locator('article');
  await expect(article.getByText('<b>纯文本正文</b>', { exact: true })).toBeVisible();
  await expect(article.getByRole('button', { name: '编辑帖子' })).toHaveCount(0);
  await expect(article.getByRole('button', { name: '删除帖子' })).toHaveCount(0);
  await expect(article.getByText('样本评论')).toBeVisible();
  await expect(article.locator('.post-author time')).toHaveAttribute('datetime', /T/);
  await expect(article.getByRole('button', { name: '点赞 1' })).toHaveAttribute('aria-pressed', 'true');
  await article.getByRole('button', { name: '点赞 1' }).click();
  await expect(article.getByRole('button', { name: '点赞 0' })).toBeVisible();
  await page.getByRole('button', { name: '总社区' }).click();
  await expect(page.getByText('当前范围暂无帖子。')).toBeVisible();
  await page.getByLabel('正文').fill('新帖子');
  await page.getByRole('button', { name: '发布' }).click();
  const publishedPost = page.locator('article').filter({ hasText: '新帖子' });
  await publishedPost.getByRole('button', { name: '评论 0' }).click();
  await publishedPost.getByLabel('评论内容').fill('跟帖内容');
  await publishedPost.getByRole('button', { name: '发送评论' }).click();
  await expect(publishedPost.getByText('跟帖内容')).toBeVisible();
  await page.locator('#user-back-btn').click();
  await expect(page).toHaveURL(/terminal\/\?secid=1.600000/);
  await expect(page.locator('#chart-stage')).toBeVisible();
});

test('authors can edit only their own posts within a community', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-edit-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = (await post('register', { user: '社区作者' + suffix, hash })).token;
  const reader = (await post('register', { user: '社区读者' + suffix, hash })).token;
  const board = { scope: 'stock', key: '1.600519' };
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/4gNnAAAAAElFTkSuQmCC';
  const upload = await post('community/upload', { token: owner, data: 'data:image/png;base64,' + image });
  const created = await post('community/post', { token: owner, ...board, text: '原始观点', images: [upload.url] });
  expect(created.code).toBe(0);

  const edited = await post('community/post/edit', {
    token: owner, ...board, postId: created.post.id, text: '更新后的观点',
  });
  expect(edited).toMatchObject({ code: 0, post: { id: created.post.id, text: '更新后的观点', images: [upload.url] } });

  const denied = await post('community/post/edit', {
    token: reader, ...board, postId: created.post.id, text: '越权修改',
  });
  expect(denied.code).toBe(1);

  const ownerList = await post('community/list', { token: owner, ...board });
  const readerList = await post('community/list', { token: reader, ...board });
  expect(ownerList.posts[0]).toMatchObject({ id: created.post.id, text: '更新后的观点', mine: true });
  expect(readerList.posts[0]).toMatchObject({ id: created.post.id, text: '更新后的观点', mine: false });
  expect(JSON.stringify(readerList.posts[0])).not.toContain('社区作者' + suffix);
});

test('authors can delete their own posts without breaking shared community images', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-delete-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = (await post('register', { user: '删帖作者' + suffix, hash })).token;
  const reader = (await post('register', { user: '删帖读者' + suffix, hash })).token;
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/4gNnAAAAAElFTkSuQmCC';
  const uploaded = await post('community/upload', { token: owner, data: 'data:image/png;base64,' + image });
  expect(uploaded.code).toBe(0);
  await post('profile/save', { token: owner, avatar: uploaded.url });
  const board = { scope: 'stock', key: '1.600519' };
  const created = await post('community/post', { token: owner, ...board, text: '带图帖子', images: [uploaded.url] });
  expect(created.code).toBe(0);

  const denied = await post('community/post/delete', { token: reader, ...board, postId: created.post.id });
  expect(denied.code).toBe(1);
  const removed = await post('community/post/delete', { token: owner, ...board, postId: created.post.id });
  expect(removed).toMatchObject({ code: 0, deleted: true });
  const remaining = await post('community/list', { token: reader, ...board });
  expect(remaining.posts.some(item => item.id === created.post.id)).toBe(false);
  expect((await request.get(appUrl + uploaded.url)).status()).toBe(200);

  const orphan = await post('community/upload', { token: owner, data: 'data:image/png;base64,' + image });
  const orphanPost = await post('community/post', { token: owner, ...board, text: '独立图片', images: [orphan.url] });
  await post('community/post/delete', { token: owner, ...board, postId: orphanPost.post.id });
  expect((await request.get(appUrl + orphan.url)).status()).toBe(404);
});

test('comment authors and post authors can remove comments but unrelated users cannot', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-comment-delete-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const author = (await post('register', { user: '楼主' + suffix, hash })).token;
  const commenter = (await post('register', { user: '评论者' + suffix, hash })).token;
  const stranger = (await post('register', { user: '路人' + suffix, hash })).token;
  const board = { scope: 'stock', key: '1.600519' };
  const created = await post('community/post', { token: author, ...board, text: '讨论' });
  const comment = await post('community/comment', { token: commenter, ...board, postId: created.post.id, text: '待删除评论' });
  expect(comment.code).toBe(0);
  const listed = await post('community/list', { token: stranger, ...board });
  const commentId = listed.posts[0].comments[0].id;

  expect(listed.posts[0].comments[0]).toMatchObject({ mine: false, canDelete: false });
  expect(await post('community/comment/delete', { token: stranger, ...board, postId: created.post.id, commentId })).toMatchObject({ code: 1 });
  expect(await post('community/comment/delete', { token: commenter, ...board, postId: created.post.id, commentId })).toMatchObject({ code: 0, deleted: true });

  const second = await post('community/comment', { token: commenter, ...board, postId: created.post.id, text: '楼主可管理' });
  expect(second.code).toBe(0);
  const latest = await post('community/list', { token: author, ...board });
  const secondId = latest.posts[0].comments[0].id;
  expect(latest.posts[0].comments[0]).toMatchObject({ mine: false, canDelete: true });
  expect(await post('community/comment/delete', { token: author, ...board, postId: created.post.id, commentId: secondId })).toMatchObject({ code: 0, deleted: true });
  expect((await post('community/list', { token: author, ...board })).posts[0].comments).toEqual([]);
});

test('community post authors can edit posts and moderate comments from the page', async ({ request, appUrl, page }) => {
  const hash = createHash('sha256').update('community-page-management-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = (await post('register', { user: '页面楼主' + suffix, hash })).token;
  const commenter = (await post('register', { user: '页面评论者' + suffix, hash })).token;
  const board = { scope: 'stock', key: '1.600519' };
  const created = await post('community/post', { token: owner, ...board, text: '页面旧正文' });
  await post('community/comment', { token: commenter, ...board, postId: created.post.id, text: '需要管理的评论' });

  await page.addInitScript(token => localStorage.setItem('tdx_token', token), owner);
  page.on('dialog', dialog => dialog.accept());
  await page.goto(appUrl + '/community/?secid=1.600519');
  const article = page.locator('article').filter({ hasText: '页面旧正文' });
  await expect(article.getByRole('button', { name: '编辑帖子' })).toBeVisible();
  await expect(article.getByRole('button', { name: '删除帖子' })).toBeVisible();
  await article.getByRole('button', { name: '编辑帖子' }).click();
  await page.getByLabel('编辑正文').fill('页面新正文');
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('article').filter({ hasText: '页面新正文' })).toBeVisible();

  const updated = page.locator('article').filter({ hasText: '页面新正文' });
  await updated.getByRole('button', { name: '删除评论' }).click();
  await expect(updated.getByText('需要管理的评论')).toHaveCount(0);
  await updated.getByRole('button', { name: '删除帖子' }).click();
  await expect(page.locator('article').filter({ hasText: '页面新正文' })).toHaveCount(0);
});

test('community list supports stable cursor pages and preserves the default response', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-pagination-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const token = (await post('register', { user: '分页测试' + suffix, hash })).token;
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  for (let index = 0; index < 35; index++) {
    const created = await post('community/post', { token, ...board, text: '分页帖子' + index });
    expect(created.code).toBe(0);
  }

  const legacy = await post('community/list', { token, ...board });
  expect(legacy.posts).toHaveLength(35);
  expect(legacy).not.toHaveProperty('nextCursor');

  const first = await post('community/list', { token, ...board, limit: 12 });
  expect(first.posts).toHaveLength(12);
  expect(typeof first.nextCursor).toBe('string');
  const pages = [...first.posts];
  const inserted = await post('community/post', { token, ...board, text: '分页后新增帖子' });
  expect(inserted.code).toBe(0);
  let cursor = first.nextCursor;
  while (cursor) {
    const next = await post('community/list', { token, ...board, limit: 12, cursor });
    pages.push(...next.posts);
    cursor = next.nextCursor;
  }
  expect(new Set(pages.map(item => item.id)).size).toBe(35);
  expect(pages.map(item => item.id)).toEqual(legacy.posts.map(item => item.id));
  expect(pages.some(item => item.id === inserted.post.id)).toBe(false);
  expect(await post('community/list', { token, ...board, limit: 12, cursor: 'invalid' })).toMatchObject({ code: 1 });
});

test('community page appends the next post page without replacing visible posts', async ({ request, appUrl, page }) => {
  const hash = createHash('sha256').update('community-page-pagination-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const token = (await post('register', { user: '页面分页' + suffix, hash })).token;
  const secid = '1.' + Date.now().toString().slice(-6);
  for (let index = 0; index < 35; index++) {
    await post('community/post', { token, scope: 'stock', key: secid, text: '页面分页帖子' + index });
  }

  await page.addInitScript(value => localStorage.setItem('tdx_token', value), token);
  await page.goto(appUrl + '/community/?secid=' + secid);
  await expect(page.locator('article')).toHaveCount(30);
  await page.getByRole('button', { name: '加载更多' }).click();
  await expect(page.locator('article')).toHaveCount(35);
  await expect(page.getByRole('button', { name: '加载更多' })).toHaveCount(0);
  await expect(page.locator('article').getByText('页面分页帖子0', { exact: true })).toHaveCount(1);

  const olderPost = page.locator('article').filter({ has: page.getByText('页面分页帖子0', { exact: true }) });
  await olderPost.getByRole('button', { name: '评论 0' }).click();
  await olderPost.getByLabel('评论内容').fill('分页后仍可互动');
  await olderPost.getByRole('button', { name: '发送评论' }).click();
  await expect(olderPost.getByText('分页后仍可互动')).toBeVisible();
  await expect(page.locator('article')).toHaveCount(35);
});

test('community write limits apply per account and reject immediate duplicate posts', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-rate-limit-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const first = (await post('register', { user: '限流甲' + suffix, hash })).token;
  const second = (await post('register', { user: '限流乙' + suffix, hash })).token;
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };

  const firstPost = await post('community/post', { token: first, ...board, text: '内容去重校验' });
  expect(firstPost.code).toBe(0);
  expect(await post('community/post', { token: first, ...board, text: '内容去重校验' })).toMatchObject({ code: 1, msg: '请勿短时间重复发布相同内容' });
  for (let index = 1; index < 60; index++) {
    expect((await post('community/post', { token: first, ...board, text: '不同内容' + index })).code).toBe(0);
  }
  expect(await post('community/post', { token: first, ...board, text: '第六十一条' })).toMatchObject({ code: 1, msg: '操作过于频繁，请稍后再试' });
  expect((await post('community/post', { token: second, ...board, text: '另一个账号不受影响' })).code).toBe(0);
});

test('community reports and local admin moderation hide, restore and mute', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-moderation-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const author = await post('register', { user: '举报作者' + suffix, hash });
  const reader = await post('register', { user: '举报读者' + suffix, hash });
  const adminHash = createHash('sha256').update('admin-password').digest('hex');
  const registeredAdmin = await post('register', { user: '恢复管理员', hash: adminHash });
  const admin = registeredAdmin.code === 0 ? registeredAdmin : await post('login', { user: '恢复管理员', hash: adminHash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: author.token, ...board, text: '待审核帖子' });
  expect(created.code).toBe(0);
  expect(await post('community/report', { token: reader.token, ...board, postId: created.post.id, reason: '不友善内容' })).toMatchObject({ code: 0, reported: true });
  expect(await post('community/report', { token: reader.token, ...board, postId: created.post.id, reason: '重复举报' })).toMatchObject({ code: 1, msg: '你已举报过这条帖子' });
  expect(await post('community/moderation/list', { token: reader.token })).toMatchObject({ code: 1 });
  expect(await post('community/moderation/action', { token: admin.token, ...board, postId: created.post.id, action: 'hide' })).toMatchObject({ code: 0, updated: true });
  expect((await post('community/list', { token: reader.token, ...board })).posts).toEqual([]);
  expect((await post('community/list', { token: author.token, ...board })).posts[0]).toMatchObject({ id: created.post.id });
  expect(await post('community/moderation/action', { token: admin.token, ...board, postId: created.post.id, action: 'restore' })).toMatchObject({ code: 0 });
  expect((await post('community/list', { token: reader.token, ...board })).posts).toHaveLength(1);
  expect(await post('community/moderation/action', { token: admin.token, action: 'mute', targetUser: reader.user, durationMinutes: 5 })).toMatchObject({ code: 0 });
  expect(await post('community/comment', { token: reader.token, ...board, postId: created.post.id, text: '被禁言评论' })).toMatchObject({ code: 1, msg: '账号暂时无法发帖或评论' });
  expect(await post('community/moderation/action', { token: admin.token, action: 'unmute', targetUser: reader.user })).toMatchObject({ code: 0 });
  expect((await post('community/comment', { token: reader.token, ...board, postId: created.post.id, text: '解禁后评论' })).code).toBe(0);
});

test('community notifications cover comments, likes, moderation and read state', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-notification-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const author = await post('register', { user: '通知作者' + suffix, hash });
  const reader = await post('register', { user: '通知读者' + suffix, hash });
  const adminHash = createHash('sha256').update('admin-password').digest('hex');
  const registeredAdmin = await post('register', { user: '恢复管理员', hash: adminHash });
  const admin = registeredAdmin.code === 0 ? registeredAdmin : await post('login', { user: '恢复管理员', hash: adminHash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: author.token, ...board, text: '通知帖子' });
  await post('community/comment', { token: reader.token, ...board, postId: created.post.id, text: '通知评论' });
  await post('community/like', { token: reader.token, ...board, postId: created.post.id, liked: true });
  let notifications = await post('community/notifications', { token: author.token });
  expect(notifications).toMatchObject({ code: 0, unread: 2 });
  expect(notifications.notifications.map(item => item.type).sort()).toEqual(['comment', 'like']);
  expect(await post('community/notifications/read', { token: author.token, ids: [notifications.notifications[0].id] })).toMatchObject({ code: 0, unread: 1 });
  expect(await post('community/moderation/action', { token: admin.token, ...board, postId: created.post.id, action: 'hide' })).toMatchObject({ code: 0 });
  notifications = await post('community/notifications', { token: author.token });
  expect(notifications.unread).toBe(2);
});

test('community list filters keywords and supports stable hot sorting', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-search-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const author = await post('register', { user: '搜索作者' + suffix, hash });
  const reader = await post('register', { user: '搜索读者' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const hot = await post('community/post', { token: author.token, ...board, text: '热门关键词' });
  await post('community/post', { token: author.token, ...board, text: '普通关键词' });
  await post('community/like', { token: reader.token, ...board, postId: hot.post.id, liked: true });
  const filtered = await post('community/list', { token: reader.token, ...board, keyword: '热门', sort: 'newest', limit: 10 });
  expect(filtered.posts).toHaveLength(1);
  expect(filtered.posts[0].id).toBe(hot.post.id);
  const sorted = await post('community/list', { token: reader.token, ...board, sort: 'hot', limit: 10 });
  expect(sorted.posts[0].id).toBe(hot.post.id);
});

test('community comments expose public nicknames and avatars without revealing account names', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-comment-profile-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '评论头像作者' + suffix, hash });
  const commenterName = '评论头像用户' + suffix;
  const commenter = await post('register', { user: commenterName, hash });
  const anonymousName = '未设置昵称用户' + suffix;
  const anonymous = await post('register', { user: anonymousName, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '头像评论测试帖子' });
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=';
  const upload = await post('community/upload', { token: commenter.token, data: 'data:image/png;base64,' + image });
  await post('profile/save', { token: commenter.token, nickname: '公开昵称', avatar: upload.url });
  await post('community/comment', { token: commenter.token, ...board, postId: created.post.id, text: '头像测试评论' });
  await post('community/comment', { token: anonymous.token, ...board, postId: created.post.id, text: '默认昵称测试评论' });
  const comments = (await post('community/list', { token: owner.token, ...board })).posts[0].comments;
  expect(comments[0]).toMatchObject({ nickname: '公开昵称', avatar: upload.url, text: '头像测试评论' });
  expect(comments[1]).toMatchObject({ nickname: '用户', text: '默认昵称测试评论' });
  expect(JSON.stringify(comments)).not.toContain(commenterName);
  expect(JSON.stringify(comments)).not.toContain(anonymousName);
});

test('community supports one-level replies to comments and rejects invalid reply targets', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-comment-reply-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '回复帖子作者' + suffix, hash });
  const first = await post('register', { user: '首条评论用户' + suffix, hash });
  const replier = await post('register', { user: '回复评论用户' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '回复功能帖子' });
  await post('profile/save', { token: first.token, nickname: '首位用户' });
  await post('community/comment', { token: first.token, ...board, postId: created.post.id, text: '第一条评论' });
  const postView = (await post('community/list', { token: owner.token, ...board })).posts[0];
  const parentId = postView.comments[0].id;
  expect(await post('community/comment', { token: replier.token, ...board, postId: created.post.id, parentCommentId: parentId, text: '回复第一条' })).toMatchObject({ code: 0 });
  expect(await post('community/comment', { token: replier.token, ...board, postId: created.post.id, parentCommentId: 'missing-comment', text: '非法回复' })).toMatchObject({ code: 1, msg: '被回复的评论不存在' });
  const latest = (await post('community/list', { token: owner.token, ...board })).posts[0];
  expect(latest.comments[1]).toMatchObject({ text: '回复第一条', parentCommentId: parentId, replyToNickname: '首位用户' });
});

test('community allows replies to replies while preserving the direct target', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-comment-thread-api-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '多层回复作者' + suffix, hash });
  const first = await post('register', { user: '多层回复首层' + suffix, hash });
  const second = await post('register', { user: '多层回复二层' + suffix, hash });
  const third = await post('register', { user: '多层回复三层' + suffix, hash });
  await post('profile/save', { token: owner.token, nickname: '帖子作者' });
  await post('profile/save', { token: first.token, nickname: '首层用户' });
  await post('profile/save', { token: second.token, nickname: '二层用户' });
  await post('profile/save', { token: third.token, nickname: '三层用户' });
  const marketCode = Number(Date.now().toString().slice(-6));
  const board = { scope: 'stock', key: '1.' + String(marketCode).padStart(6, '0') };
  const otherMarketCode = marketCode === 999999 ? 999998 : marketCode + 1;
  const otherBoard = { scope: 'stock', key: '1.' + String(otherMarketCode).padStart(6, '0') };
  const created = await post('community/post', { token: owner.token, ...board, text: '多层回复接口测试' });
  const other = await post('community/post', { token: owner.token, ...otherBoard, text: '跨帖回复目标测试' });
  await post('community/comment', { token: first.token, ...board, postId: created.post.id, text: '主评论' });
  const parentId = (await post('community/list', { token: owner.token, ...board })).posts[0].comments[0].id;
  const firstReply = await post('community/comment', { token: second.token, ...board, postId: created.post.id, parentCommentId: parentId, text: '第一层回复' });
  expect(firstReply).toMatchObject({ code: 0 });
  const replies = (await post('community/list', { token: owner.token, ...board })).posts[0].comments;
  const firstReplyId = replies[1].id;
  const nested = await post('community/comment', { token: third.token, ...board, postId: created.post.id, parentCommentId: firstReplyId, text: '回复第一层回复' });
  expect(nested).toMatchObject({ code: 0 });
  expect(await post('community/comment', { token: third.token, ...otherBoard, postId: other.post.id, parentCommentId: parentId, text: '跨帖回复' })).toMatchObject({ code: 1, msg: '被回复的评论不存在' });
  const latest = (await post('community/list', { token: owner.token, ...board })).posts[0];
  expect(latest.comments[2]).toMatchObject({ text: '回复第一层回复', parentCommentId: firstReplyId, replyToNickname: '二层用户' });
  const notifications = await post('community/notifications', { token: second.token });
  expect(notifications.notifications.some(item => item.type === 'comment' && item.actor === '多层回复三层' + suffix)).toBe(true);
  expect(JSON.stringify(latest.comments)).not.toContain('多层回复三层' + suffix);
  expect(await post('community/comment/delete', { token: owner.token, ...board, postId: created.post.id, commentId: firstReplyId })).toMatchObject({ code: 0 });
  const afterDelete = (await post('community/list', { token: owner.token, ...board })).posts[0].comments;
  expect(afterDelete[1]).toMatchObject({ text: '回复第一层回复', parentCommentId: parentId, replyToNickname: '首层用户' });
  expect(await post('community/comment/delete', { token: owner.token, ...board, postId: created.post.id, commentId: parentId })).toMatchObject({ code: 0 });
  const afterRootDelete = (await post('community/list', { token: owner.token, ...board })).posts[0].comments;
  expect(afterRootDelete).toHaveLength(1);
  expect(afterRootDelete[0]).toMatchObject({ text: '回复第一层回复' });
  expect(afterRootDelete[0]).not.toHaveProperty('parentCommentId');
  expect(afterRootDelete[0]).not.toHaveProperty('replyToNickname');
});

test('community marks post authors on comments without exposing account names', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-comment-author-badge-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const ownerName = '评论作者身份' + suffix;
  const owner = await post('register', { user: ownerName, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '作者标记测试帖子' });
  await post('community/comment', { token: owner.token, ...board, postId: created.post.id, text: '作者自己的评论' });
  const comment = (await post('community/list', { token: owner.token, ...board })).posts[0].comments[0];
  expect(comment).toMatchObject({ nickname: '用户', isAuthor: true, text: '作者自己的评论' });
  expect(JSON.stringify(comment)).not.toContain(ownerName);
});

test('community collapses and expands one-level replies without changing the top-level feed', async ({ request, appUrl, page }) => {
  const hash = createHash('sha256').update('community-comment-thread-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '评论线程作者' + suffix, hash });
  const replier = await post('register', { user: '评论线程回复者' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '回复展示测试帖子' });
  await post('community/comment', { token: replier.token, ...board, postId: created.post.id, text: '顶层评论' });
  const parentId = (await post('community/list', { token: owner.token, ...board })).posts[0].comments[0].id;
  for (let index = 1; index <= 3; index++) {
    expect(await post('community/comment', { token: replier.token, ...board, postId: created.post.id, parentCommentId: parentId, text: '回复内容' + index })).toMatchObject({ code: 0 });
  }
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), owner.token);
  await page.goto(appUrl + '/community/?secid=' + board.key);
  const article = page.locator('article').filter({ hasText: '回复展示测试帖子' });
  const parentComment = article.getByRole('listitem').filter({ hasText: '顶层评论' });
  await parentComment.getByRole('button', { name: '回复评论' }).click();
  await expect(article.getByLabel('回复 用户')).toBeVisible();
  await article.getByRole('button', { name: '取消回复' }).click();
  await expect(article.getByLabel('评论内容')).toBeVisible();
  await expect(article.getByRole('button', { name: '展开剩余 1 条回复' })).toBeVisible();
  await expect(article.getByText(/回复内容3/)).toHaveCount(0);
  await article.getByRole('button', { name: '展开剩余 1 条回复' }).click();
  await expect(article.getByText(/回复内容3/)).toBeVisible();
  await expect(article.getByRole('button', { name: '收起回复' })).toBeVisible();
  await article.getByRole('button', { name: '收起回复' }).click();
  await expect(article.getByText(/回复内容3/)).toHaveCount(0);
});

test('community can reply to a visible reply from the thread', async ({ request, appUrl, page }) => {
  const hash = createHash('sha256').update('community-reply-to-reply-ui-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '回复线程页面作者' + suffix, hash });
  const first = await post('register', { user: '回复线程页面首评' + suffix, hash });
  const second = await post('register', { user: '回复线程页面二评' + suffix, hash });
  const actor = await post('register', { user: '回复线程页面回复者' + suffix, hash });
  await post('profile/save', { token: second.token, nickname: '第二层目标' });
  await post('profile/save', { token: actor.token, nickname: '当前回复者' });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '回复回复页面测试' });
  await post('community/comment', { token: first.token, ...board, postId: created.post.id, text: '主评论' });
  const parentId = (await post('community/list', { token: owner.token, ...board })).posts[0].comments[0].id;
  await post('community/comment', { token: second.token, ...board, postId: created.post.id, parentCommentId: parentId, text: '第一层回复' });
  const firstReplyId = (await post('community/list', { token: owner.token, ...board })).posts[0].comments[1].id;
  await post('community/comment', { token: actor.token, ...board, postId: created.post.id, parentCommentId: firstReplyId, text: '第二层回复' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), actor.token);
  await page.goto(appUrl + '/community/?secid=' + board.key);
  const article = page.locator('article').filter({ hasText: '回复回复页面测试' });
  const replyRow = article.locator('.comment-row').filter({ hasText: '第二层回复' });
  await replyRow.getByRole('button', { name: '回复评论' }).click();
  await expect(article.getByLabel('回复 当前回复者')).toBeVisible();
  await article.getByLabel('回复 当前回复者').fill('第三层回复');
  await article.getByRole('button', { name: '发送评论' }).click();
  await expect(article.getByText(/回复 当前回复者：第三层回复/)).toBeVisible();
  await expect(article.locator('.comment-thread')).toHaveCount(1);
  await expect(article.locator('.comment-summary span')).toHaveText('4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('community composer clears reply context when opening a different post', async ({ request, appUrl, page }) => {
  const hash = createHash('sha256').update('community-comment-composer-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '输入框作者' + suffix, hash });
  const reader = await post('register', { user: '输入框评论者' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const first = await post('community/post', { token: owner.token, ...board, text: '第一条输入帖子' });
  const second = await post('community/post', { token: owner.token, ...board, text: '第二条输入帖子' });
  await post('community/comment', { token: reader.token, ...board, postId: first.post.id, text: '可回复的评论' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), owner.token);
  await page.goto(appUrl + '/community/?secid=' + board.key);
  const firstArticle = page.locator('article').filter({ hasText: '第一条输入帖子' });
  const secondArticle = page.locator('article').filter({ hasText: '第二条输入帖子' });
  await firstArticle.locator('.comment-row').getByRole('button', { name: '回复评论' }).click();
  await expect(firstArticle.getByLabel('回复 用户')).toBeVisible();
  await secondArticle.getByRole('button', { name: '评论 0' }).click();
  await expect(secondArticle.getByLabel('评论内容')).toBeVisible();
  await expect(secondArticle.locator('.reply-context')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('community supports follows and personal activity summaries', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-follow-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '关注作者' + suffix, hash });
  const reader = await post('register', { user: '关注读者' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '关注范围帖子' });
  expect(await post('community/follows/toggle', { token: reader.token, ...board })).toMatchObject({ code: 0, followed: true });
  expect(await post('community/follows', { token: reader.token })).toMatchObject({ code: 0, follows: ['stock:' + board.key] });
  await post('community/comment', { token: reader.token, ...board, postId: created.post.id, text: '我的评论' });
  await post('community/like', { token: reader.token, ...board, postId: created.post.id, liked: true });
  expect((await post('community/activity', { token: reader.token, kind: 'comments' })).activity).toHaveLength(1);
  expect((await post('community/activity', { token: reader.token, kind: 'likes' })).activity).toHaveLength(1);
  expect(await post('community/follows/toggle', { token: reader.token, ...board })).toMatchObject({ code: 0, followed: false });
});

test('community analytics panel keeps the post feed available when analysis data is absent', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('community-analytics-page-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区分析页面', hash } })).json();
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  const secid = '1.' + Date.now().toString().slice(-6);
  let realtimeRequests = 0;
  await page.clock.install();
  await page.route('**/api/user/community/realtime-analytics', route => {
    realtimeRequests += 1;
    return route.fulfill({ json: {
      code: 0, enabled: false, available: false, scopes: [], engine: '', generatedAt: 0,
    } });
  });
  await page.goto(appUrl + '/community/?secid=' + secid);
  await expect(page.getByRole('heading', { name: '社区热度' })).toBeVisible();
  await expect(page.getByText('围绕个股、行业与地区，和真实投资者交流每一个关键判断。')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '实时互动' })).toHaveCount(0);
  await expect(page.getByText('分析数据尚未生成')).toBeVisible();
  await expect(page.getByLabel('排序').locator('option', { hasText: '关注推荐' })).toHaveCount(1);
  await expect(page.getByText('当前范围暂无帖子。')).toBeVisible();
  await page.clock.fastForward(60000);
  expect(realtimeRequests).toBe(1);
});

test('community analytics waits for a board selection before reading scoped results', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('community-analytics-board-selection-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区板块选择', hash } })).json();
  let offlineRequests = 0;
  let realtimeRequests = 0;
  await page.route('**/api/sectors*', route => route.fulfill({ json: {
    code: 0, list: [{ code: 'diyu_520000', name: '贵州省' }],
  } }));
  await page.route('**/api/user/community/analytics', route => {
    offlineRequests++;
    return route.fulfill({ json: { code: 0, available: true, generatedAt: 1, scopes: [], hotPosts: [] } });
  });
  await page.route('**/api/user/community/realtime-analytics', route => {
    realtimeRequests++;
    return route.fulfill({ json: { code: 0, enabled: true, available: true, generatedAt: 1, scopes: [] } });
  });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  await page.goto(appUrl + '/community/?scope=region');
  await expect(page.getByText('请选择板块后查看社区热度')).toBeVisible();
  await expect(page.getByText('请选择板块后查看实时互动')).toBeVisible();
  expect(offlineRequests).toBe(0);
  expect(realtimeRequests).toBe(1);
  await page.getByLabel('板块').selectOption('diyu_520000');
  await expect.poll(() => offlineRequests).toBe(1);
  await expect.poll(() => realtimeRequests).toBe(2);
  await expect(page.getByText('当前范围暂无社区热度')).toBeVisible();
  await expect(page.getByText('当前范围暂无实时互动')).toBeVisible();
});

test('community page reports realtime analytics unavailable without hiding offline heat', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('community-realtime-unavailable-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区实时不可用', hash } })).json();
  await page.route('**/api/user/community/realtime-analytics', route => route.fulfill({ json: {
    code: 0, enabled: true, available: false, scopes: [], engine: 'flink-kafka', generatedAt: 0,
  } }));
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  await page.goto(appUrl + '/community/');
  await expect(page.getByRole('heading', { name: '社区热度' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '实时互动' })).toBeVisible();
  await expect(page.getByText('实时分析暂不可用')).toBeVisible();
  await expect(page.getByText('分析数据尚未生成')).toBeVisible();
});

test('community page shows realtime interaction metrics beside offline heat', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('community-realtime-page-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区实时页面', hash } })).json();
  const queries = [];
  await page.clock.install();
  await page.route('**/api/user/community/realtime-analytics', route => {
    const query = route.request().postDataJSON();
    queries.push(query);
    const scopeKey = query.scope === 'all' ? 'all:all' : `${query.scope}:${query.key}`;
    const now = Date.now();
    const posts = query.scope === 'stock' && query.key === '1.600519' ? 5 : 4;
    return route.fulfill({ json: {
      code: 0,
      enabled: true,
      available: true,
      engine: 'flink-kafka',
      generatedAt: now,
      scopes: [{ scopeKey, windowStart: now - 300000, windowEnd: now, posts, comments: 12, likes: 23, participants: 8 }],
    } });
  });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  await page.goto(appUrl + '/community/');
  await expect(page.getByRole('heading', { name: '社区热度' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '实时互动' })).toBeVisible();
  await expect(page.getByText('KAFKA · FLINK')).toBeVisible();
  await expect(page.locator('.realtime-metrics dd').nth(0)).toHaveText('4');
  await expect(page.locator('.realtime-metrics dd').nth(1)).toHaveText('12');
  await expect(page.locator('.realtime-metrics dd').nth(2)).toHaveText('23');
  await expect(page.locator('.realtime-metrics dd').nth(3)).toHaveText('8');
  await page.clock.fastForward(30000);
  await expect.poll(() => queries.length).toBe(2);
  await expect.poll(() => queries.at(-1)).toMatchObject({ scope: 'all', key: '' });
  await page.getByRole('button', { name: '个股社区' }).click();
  await page.getByLabel(/证券代码/).fill('1.600519');
  await page.getByLabel(/证券代码/).press('Tab');
  await expect.poll(() => queries.at(-1)).toMatchObject({ scope: 'stock', key: '1.600519' });
  await expect(page.locator('.realtime-metrics dd').nth(0)).toHaveText('5');
  const requestCount = queries.length;
  await page.goto(appUrl + '/');
  await page.clock.fastForward(60000);
  expect(queries).toHaveLength(requestCount);
});

test('community realtime polling stops after account sign-out', async ({ page, request, appUrl }) => {
  const hash = createHash('sha256').update('community-realtime-signout-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区实时退出', hash } })).json();
  let realtimeRequests = 0;
  await page.clock.install();
  await page.route('**/api/user/community/realtime-analytics', route => {
    realtimeRequests += 1;
    return route.fulfill({ json: {
      code: 0, enabled: true, available: false, scopes: [], engine: 'flink-kafka', generatedAt: 0,
    } });
  });
  await page.addInitScript(token => localStorage.setItem('tdx_token', token), registered.token);
  await page.goto(appUrl + '/community/');
  await expect(page.getByRole('heading', { name: '实时互动' })).toBeVisible();
  expect(realtimeRequests).toBe(1);
  await page.evaluate(() => {
    localStorage.removeItem('tdx_token');
    document.dispatchEvent(new Event('panpanle:account-changed'));
  });
  await page.clock.fastForward(60000);
  expect(realtimeRequests).toBe(1);
});

test('community behavior events cover interactions without exposing post text', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-analytics-events-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '分析发帖者' + suffix, hash });
  const actor = await post('register', { user: '分析互动者' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const created = await post('community/post', { token: owner.token, ...board, text: '这段正文不应该出现在分析事件里' });
  await post('community/comment', { token: actor.token, ...board, postId: created.post.id, text: '这段评论也不应该出现在分析事件里' });
  await post('community/like', { token: actor.token, ...board, postId: created.post.id, liked: true });
  await post('community/follows/toggle', { token: actor.token, ...board });
  await post('community/report', { token: actor.token, ...board, postId: created.post.id, reason: '分析举报' });
  const events = await post('events', { token: actor.token, limit: 5000 });
  const communityEvents = events.list.filter(item => item.action);
  expect(communityEvents.map(item => item.action)).toEqual(expect.arrayContaining(['comment', 'like', 'follow', 'report']));
  expect(communityEvents.find(item => item.action === 'comment')).toMatchObject({ scope: 'stock', key: board.key });
  expect(communityEvents.filter(item => item.action === 'comment' || item.action === 'like' || item.action === 'report')
    .every(item => /^[a-f0-9]{64}$/.test(item.postId))).toBe(true);
  expect(JSON.stringify(communityEvents)).not.toContain('这段正文');
  expect(JSON.stringify(communityEvents)).not.toContain('这段评论');
});

test('community analytics endpoint is read-only and returns a safe empty state when no result exists', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-analytics-endpoint-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '社区分析读取', hash } })).json();
  const result = await (await request.post(appUrl + '/api/user/community/analytics', { data: { token: registered.token, scope: 'stock', key: '1.600519' } })).json();
  expect(result).toMatchObject({ code: 0, available: false, scopes: [], hotPosts: [] });
});

test('community recommended feed only uses the current account follows', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('community-recommendation-password').digest('hex');
  const post = async (route, data) => (await request.post(appUrl + '/api/user/' + route, { data })).json();
  const suffix = Date.now().toString(36);
  const owner = await post('register', { user: '推荐作者' + suffix, hash });
  const reader = await post('register', { user: '推荐读者' + suffix, hash });
  const board = { scope: 'stock', key: '1.' + Date.now().toString().slice(-6) };
  const followed = await post('community/post', { token: owner.token, ...board, text: '关注范围推荐帖子' });
  await post('community/post', { token: owner.token, scope: 'industry', key: 'BK' + Date.now().toString().slice(-4), text: '未关注范围帖子' });
  await post('community/follows/toggle', { token: reader.token, ...board });
  const recommended = await post('community/list', { token: reader.token, scope: 'all', sort: 'recommended', limit: 10 });
  expect(recommended.code).toBe(0);
  expect(recommended.posts.map(item => item.id)).toContain(followed.post.id);
  const stranger = await post('register', { user: '无关注者' + suffix, hash });
  expect(await post('community/list', { token: stranger.token, scope: 'all', sort: 'recommended', limit: 10 }))
    .toMatchObject({ code: 0, posts: [], nextCursor: null });
});
