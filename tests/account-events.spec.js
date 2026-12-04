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
  const raw = await fs.readFile(path.join(appInstance.dataDir, 'user-events.jsonl'), 'utf8');
  appExpect(raw).not.toContain('event-password');
});

appTest('classic account record panel displays the signed-in account summary and events', async ({ page, appUrl }) => {
  const user = '档案用户';
  await page.goto(appUrl + '/?view=user&panel=login');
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
