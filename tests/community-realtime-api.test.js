const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mountCommunity } = require('../backend/modules/community');

async function withServer(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-realtime-api-'));
  const app = express();
  app.use(express.json());
  mountCommunity(app, directory, req => req.body?.token === 'token' ? 'tester' : null,
    { tester: { profile: {} } }, () => {}, { append() {} });
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}`, directory);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('realtime analytics endpoint is disabled by default', async () => {
  const previous = process.env.PANPANLE_REALTIME_ANALYTICS;
  delete process.env.PANPANLE_REALTIME_ANALYTICS;
  await withServer(async url => {
    const response = await fetch(url + '/api/user/community/realtime-analytics', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'token', scope: 'all' }),
    });
    assert.deepEqual(await response.json(), { code: 0, enabled: false, available: false, scopes: [], engine: '', generatedAt: 0 });
  });
  if (previous === undefined) delete process.env.PANPANLE_REALTIME_ANALYTICS;
  else process.env.PANPANLE_REALTIME_ANALYTICS = previous;
});

test('realtime analytics endpoint reads only the selected scope when enabled', async () => {
  const previous = process.env.PANPANLE_REALTIME_ANALYTICS;
  process.env.PANPANLE_REALTIME_ANALYTICS = '1';
  await withServer(async (url, directory) => {
    fs.writeFileSync(path.join(directory, 'community-realtime-stats.json'), JSON.stringify({
      version: 1,
      engine: 'flink-kafka',
      generatedAt: 1234,
      scopes: [{ scopeKey: 'stock:1.600519', windowStart: 1000, windowEnd: 2000, posts: 2, comments: 3, likes: 4, participants: 5 }],
    }));
    const response = await fetch(url + '/api/user/community/realtime-analytics', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'token', scope: 'stock', key: '1.600519' }),
    });
    assert.deepEqual(await response.json(), {
      code: 0,
      enabled: true,
      available: true,
      engine: 'flink-kafka',
      generatedAt: 1234,
      scopes: [{ scopeKey: 'stock:1.600519', windowStart: 1000, windowEnd: 2000, posts: 2, comments: 3, likes: 4, participants: 5 }],
    });
  });
  if (previous === undefined) delete process.env.PANPANLE_REALTIME_ANALYTICS;
  else process.env.PANPANLE_REALTIME_ANALYTICS = previous;
});

test('realtime analytics returns an empty available state before a board is selected', async () => {
  const previous = process.env.PANPANLE_REALTIME_ANALYTICS;
  process.env.PANPANLE_REALTIME_ANALYTICS = '1';
  await withServer(async (url, directory) => {
    fs.writeFileSync(path.join(directory, 'community-realtime-stats.json'), JSON.stringify({
      version: 1,
      engine: 'flink-kafka',
      generatedAt: 1234,
      scopes: [{ scopeKey: 'all:all', windowStart: 1000, windowEnd: 2000, posts: 1, comments: 0, likes: 0, participants: 1 }],
    }));
    const response = await fetch(url + '/api/user/community/realtime-analytics', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'token', scope: 'region', key: '' }),
    });
    assert.deepEqual(await response.json(), {
      code: 0,
      enabled: true,
      available: true,
      engine: 'flink-kafka',
      generatedAt: 1234,
      scopes: [],
    });
  });
  if (previous === undefined) delete process.env.PANPANLE_REALTIME_ANALYTICS;
  else process.env.PANPANLE_REALTIME_ANALYTICS = previous;
});
