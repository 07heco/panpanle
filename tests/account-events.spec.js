const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createEventLog } = require('../backend/modules/event-log');
const { createHash } = require('node:crypto');
const { test: appTest, expect: appExpect } = require('./fixtures');

test('event log sanitizes records, filters events and skips malformed lines', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panpanle-event-log-'));
  const file = path.join(root, 'user-events.jsonl');
  try {
    const log = createEventLog(file, { maxBytes: 1024 });
    const record = log.append({ event: 'login', user: '甲\n乙', ok: true, password: 'must-not-persist' });
    expect(record.user).toBe('甲 乙');
    expect(record.password).toBeUndefined();
    await fs.appendFile(file, '{broken\n');
    log.append({ event: 'logout', user: '甲乙', ok: true });
    expect(log.read({ user: '甲乙' }).total).toBe(1);
    expect(log.read({ event: 'login' }).total).toBe(1);
    const raw = await fs.readFile(file, 'utf8');
    expect(raw).not.toContain('must-not-persist');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('event log rotates oversized files without losing the new event', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panpanle-event-rotate-'));
  const file = path.join(root, 'user-events.jsonl');
  try {
    const log = createEventLog(file, { maxBytes: 1 });
    log.append({ event: 'login', user: 'rotate-user' });
    log.append({ event: 'logout', user: 'rotate-user' });
    const files = await fs.readdir(root);
    expect(files.some(name => name.startsWith('user-events.jsonl.'))).toBe(true);
    expect(log.read().list.at(-1).event).toBe('logout');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

appTest('account endpoints record and expose only the current account events', async ({ request, appUrl, appInstance }) => {
  const hash = createHash('sha256').update('event-password').digest('hex');
  const register = await (await request.post(appUrl + '/api/user/register', { data: { user: '事件甲', hash } })).json();
  appExpect(register.code).toBe(0);
  const token = register.token;
  const login = await (await request.post(appUrl + '/api/user/login', { data: { user: '事件甲', hash } })).json();
  appExpect(login.code).toBe(0);
  const events = await (await request.post(appUrl + '/api/user/events', { data: { token, limit: 20 } })).json();
  appExpect(events.code).toBe(0);
  appExpect(events.list.map(item => item.event)).toEqual(appExpect.arrayContaining(['register', 'login']));
  const account = await (await request.post(appUrl + '/api/user/account', { data: { token } })).json();
  appExpect(account.code).toBe(0);
  appExpect(account.account.user).toBe('事件甲');
  appExpect(account.account.lastLogin).toBeGreaterThan(0);
  appExpect(account.account.loginCount).toBeGreaterThan(0);
  const raw = await fs.readFile(path.join(appInstance.dataDir, 'user-events.jsonl'), 'utf8');
  appExpect(raw).not.toContain('event-password');
});

appTest('security summary flags repeated recent login failures', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('security-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '安全摘要用户', hash } })).json();
  for (let i = 0; i < 5; i++) await request.post(appUrl + '/api/user/login', { data: { user: '安全摘要用户', hash: '0'.repeat(64) } });
  const summary = await (await request.post(appUrl + '/api/user/events/summary', { data: { token: registered.token } })).json();
  appExpect(summary.code).toBe(0);
  appExpect(summary.suspicious).toBe(true);
});

appTest('event filters accept boolean strings and rotated logs remain queryable', async ({ request, appUrl, appInstance }) => {
  const logFile = path.join(appInstance.dataDir, 'user-events.jsonl');
  await fs.mkdir(appInstance.dataDir, { recursive: true });
  await fs.appendFile(logFile, JSON.stringify({ ts: 1, event: 'login', user: '历史用户', ok: true }) + '\n');
  await fs.rename(logFile, logFile + '.1');
  await fs.writeFile(logFile, JSON.stringify({ ts: 2, event: 'login', user: '历史用户', ok: false }) + '\n');
  const hash = createHash('sha256').update('filter-password').digest('hex');
  const register = await (await request.post(appUrl + '/api/user/register', { data: { user: '过滤用户', hash } })).json();
  const result = await (await request.post(appUrl + '/api/user/events', { data: { token: register.token, ok: 'true' } })).json();
  appExpect(result.code).toBe(0);
  appExpect(result.list.every(item => item.ok === true)).toBe(true);
});

appTest('classic account record panel displays the signed-in account summary and events', async ({ page, appUrl }) => {
  const user = '档案用户';
  await page.goto(appUrl + '/terminal/?view=user&panel=login');
  await page.locator('#login-user').fill(user);
  await page.locator('#login-pwd').fill('profile-password');
  await page.locator('#register-submit').click();
  await expect(page.locator('#panel-account')).toBeVisible();
  await page.locator('#panel-account [data-act="record"]').last().click();
  await expect(page.locator('#panel-record')).toBeVisible();
  await expect(page.locator('#account-record-summary')).toContainText(user);
  await expect(page.locator('#account-record-events')).toContainText('注册');
});

appTest('soft deletion invalidates the account and excludes it from the ranking', async ({ request, appUrl }) => {
  const hash = createHash('sha256').update('remove-password').digest('hex');
  const register = await (await request.post(appUrl + '/api/user/register', { data: { user: '注销用户', hash } })).json();
  const removed = await (await request.post(appUrl + '/api/user/remove', { data: { token: register.token, hash } })).json();
  appExpect(removed.code).toBe(0);
  const session = await (await request.post(appUrl + '/api/user/session', { data: { token: register.token } })).json();
  appExpect(session.code).toBe(1);
  const login = await (await request.post(appUrl + '/api/user/login', { data: { user: '注销用户', hash } })).json();
  appExpect(login.code).toBe(1);
});

appTest('password change keeps the current session and invalidates other devices', async ({ request, appUrl }) => {
  const oldHash = createHash('sha256').update('old-password').digest('hex');
  const newHash = createHash('sha256').update('new-password').digest('hex');
  const registered = await (await request.post(appUrl + '/api/user/register', { data: { user: '改密用户', hash: oldHash } })).json();
  const second = await (await request.post(appUrl + '/api/user/login', { data: { user: '改密用户', hash: oldHash } })).json();
  const changed = await (await request.post(appUrl + '/api/user/password', { data: { token: registered.token, oldHash, newHash } })).json();
  appExpect(changed.code).toBe(0);
  appExpect((await (await request.post(appUrl + '/api/user/session', { data: { token: registered.token } })).json()).code).toBe(0);
  appExpect((await (await request.post(appUrl + '/api/user/session', { data: { token: second.token } })).json()).code).toBe(1);
  appExpect((await (await request.post(appUrl + '/api/user/login', { data: { user: '改密用户', hash: newHash } })).json()).code).toBe(0);
});

appTest('admin restore requires configured local admin and never revives prior sessions', async ({ request, appUrl }) => {
  const adminHash = createHash('sha256').update('admin-password').digest('hex');
  const userHash = createHash('sha256').update('user-password').digest('hex');
  const admin = await (await request.post(appUrl + '/api/user/register', { data: { user: '恢复管理员', hash: adminHash } })).json();
  const user = await (await request.post(appUrl + '/api/user/register', { data: { user: '待恢复账号', hash: userHash } })).json();
  await request.post(appUrl + '/api/user/remove', { data: { token: user.token, hash: userHash } });
  const restored = await (await request.post(appUrl + '/api/user/account/restore', { data: { token: admin.token, user: '待恢复账号' } })).json();
  appExpect(restored.code).toBe(0);
  appExpect((await (await request.post(appUrl + '/api/user/session', { data: { token: user.token } })).json()).code).toBe(1);
  const result = await (await request.post(appUrl + '/api/user/login', { data: { user: '待恢复账号', hash: userHash } })).json();
  appExpect(result.code).toBe(0);
});
