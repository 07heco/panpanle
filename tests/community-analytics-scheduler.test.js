const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCommunityAnalyticsScheduler } = require('../backend/modules/community-analytics-scheduler');
const { validateStats } = require('../backend/modules/community-analytics-job');

test('community analytics scheduler prevents overlapping jobs with a file lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-scheduler-'));
  const lockPath = path.join(root, 'community.lock');
  let release;
  let calls = 0;
  const scheduler = createCommunityAnalyticsScheduler({ lockPath, rebuild: async () => {
    calls++;
    await new Promise(resolve => { release = resolve; });
    return { rows: 1 };
  } });
  const pending = scheduler.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await scheduler.tick(), { skipped: true, reason: 'running' });
  release();
  assert.deepEqual(await pending, { ok: true, result: { rows: 1 } });
  assert.equal(calls, 1);
  assert.equal(fs.existsSync(lockPath), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('community analytics scheduler reports failures and releases the lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-scheduler-failure-'));
  const lockPath = path.join(root, 'community.lock');
  const errors = [];
  const scheduler = createCommunityAnalyticsScheduler({ lockPath, rebuild: async () => { throw new Error('python unavailable'); },
    log: entry => errors.push(entry) });
  assert.deepEqual(await scheduler.tick(), { ok: false, error: 'python unavailable' });
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(errors[0].error, 'python unavailable');
  fs.rmSync(root, { recursive: true, force: true });
});

test('community analytics output validator accepts only the local MapReduce shape', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-stats-'));
  const file = path.join(root, 'community-stats.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, engine: 'local-mapreduce', scopes: [], hotPosts: [] }));
  assert.deepEqual(validateStats(file).scopes, []);
  fs.writeFileSync(file, JSON.stringify({ version: 2, engine: 'bad', scopes: [], hotPosts: [] }));
  assert.throws(() => validateStats(file), /invalid/);
  fs.rmSync(root, { recursive: true, force: true });
});
