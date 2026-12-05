const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEventId, hashUser, readNewCommunityEvents } = require('../lib/community-events');
const { bridgeOnce } = require('../event-bridge');

const salt = 'test-only-community-stream-salt';

test('event IDs and user hashes are stable without exposing the user', () => {
  assert.equal(createEventId('user-events.jsonl', 3, '{}'), createEventId('user-events.jsonl', 3, '{}'));
  assert.equal(hashUser('alice', salt), hashUser('alice', salt));
  assert.notEqual(hashUser('alice', salt), 'alice');
});

test('bridge reads community events and skips account events', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-events-'));
  fs.writeFileSync(path.join(directory, 'user-events.jsonl'), [
    JSON.stringify({ ts: 1000, event: 'login', user: 'alice', ok: true }),
    JSON.stringify({ ts: 1100, event: 'community', action: 'post', user: 'alice', scope: 'all', key: '', postId: 'abc' }),
    JSON.stringify({ ts: 1200, event: 'community', action: 'like', user: 'bob', scope: 'stock', key: '1.600519', postId: 'abc' }),
  ].join('\n') + '\n');
  const result = readNewCommunityEvents(directory, { version: 1, files: {} }, salt);
  assert.equal(result.events.length, 2);
  assert.equal(result.events[0].scopeKey, 'all:all');
  assert.equal(result.events[1].scopeKey, 'stock:1.600519');
  assert.ok(!JSON.stringify(result.events).includes('alice'));
  fs.rmSync(directory, { recursive: true, force: true });
});

test('bridge handles rotated files and resumes at saved offsets', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-events-'));
  fs.writeFileSync(path.join(directory, 'user-events.jsonl.100'), JSON.stringify({ ts: 1000, event: 'community', action: 'comment', user: 'alice', scope: 'all' }) + '\n');
  fs.writeFileSync(path.join(directory, 'user-events.jsonl'), JSON.stringify({ ts: 2000, event: 'community', action: 'post', user: 'alice', scope: 'all' }) + '\n');
  const first = readNewCommunityEvents(directory, { version: 1, files: {} }, salt);
  const second = readNewCommunityEvents(directory, first.state, salt);
  assert.equal(first.events.length, 2);
  assert.equal(second.events.length, 0);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('bridge rereads a replaced active log instead of keeping the old offset', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-events-'));
  const file = path.join(directory, 'user-events.jsonl');
  fs.writeFileSync(file, JSON.stringify({ ts: 1000, event: 'community', action: 'post', user: 'alice', scope: 'all' }) + '\n');
  const first = readNewCommunityEvents(directory, { version: 1, files: {} }, salt);
  fs.renameSync(file, path.join(directory, 'user-events.jsonl.100'));
  fs.writeFileSync(file, JSON.stringify({ ts: 2000, event: 'community', action: 'post', user: 'alice', scope: 'all' }) + '\n');
  const second = readNewCommunityEvents(directory, first.state, salt);
  assert.equal(second.events.length, 1);
  assert.equal(second.events[0].eventTs, 2000);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('bridge persists a cursor only after Kafka accepts the batch', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-events-'));
  const dataFile = path.join(directory, 'user-events.jsonl');
  const cursorFile = path.join(directory, 'cursor.json');
  fs.writeFileSync(dataFile, JSON.stringify({ ts: 1000, event: 'community', action: 'post', user: 'alice', scope: 'all' }) + '\n');
  const messages = [];
  await bridgeOnce({
    producer: { send: async request => messages.push(request) },
    dataDir: directory, cursorFile, topic: 'community.events.v1', salt,
  });
  assert.equal(messages[0].messages.length, 1);
  assert.ok(fs.existsSync(cursorFile));

  fs.appendFileSync(dataFile, JSON.stringify({ ts: 2000, event: 'community', action: 'comment', user: 'alice', scope: 'all' }) + '\n');
  await assert.rejects(() => bridgeOnce({
    producer: { send: async () => { throw new Error('broker unavailable'); } },
    dataDir: directory, cursorFile, topic: 'community.events.v1', salt,
  }), /broker unavailable/);
  const retry = [];
  await bridgeOnce({
    producer: { send: async request => retry.push(request) },
    dataDir: directory, cursorFile, topic: 'community.events.v1', salt,
  });
  assert.equal(retry[0].messages.length, 1);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('bridge limits Kafka sends to the configured batch size', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-events-'));
  const dataFile = path.join(directory, 'user-events.jsonl');
  const rows = Array.from({ length: 3 }, (_, index) => JSON.stringify({
    ts: 1000 + index, event: 'community', action: 'post', user: 'alice', scope: 'all', postId: String(index),
  })).join('\n') + '\n';
  fs.writeFileSync(dataFile, rows);
  const batches = [];
  await bridgeOnce({
    producer: { send: async request => batches.push(request.messages) },
    dataDir: directory, cursorFile: path.join(directory, 'cursor.json'), topic: 'community.events.v1', salt, batchSize: 2,
  });
  assert.deepEqual(batches.map(batch => batch.length), [2, 1]);
  fs.rmSync(directory, { recursive: true, force: true });
});
