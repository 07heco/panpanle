const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mergeStats, normalizeAnalyticsMessage, readStats, writeStats } = require('../streaming/lib/realtime-stats');

test('analytics messages normalize timestamps and counters', () => {
  const value = normalizeAnalyticsMessage({
    scopeKey: 'industry:bank',
    windowStart: '2026-12-05T10:00:00.000Z',
    windowEnd: '2026-12-05T10:05:00.000Z',
    posts: '2', comments: 3, likes: 4, participants: 5,
  });
  assert.equal(value.scopeKey, 'industry:bank');
  assert.equal(value.posts, 2);
  assert.ok(value.windowEnd > value.windowStart);
});

test('invalid analytics messages are rejected', () => {
  assert.equal(normalizeAnalyticsMessage({ scopeKey: 'all:all', windowStart: 1 }), null);
  assert.throws(() => mergeStats(null, { scopeKey: 'all:all' }), /invalid analytics message/);
});

test('realtime stats are updated atomically and can be read back', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-realtime-'));
  const file = path.join(directory, 'nested', 'community-realtime-stats.json');
  const first = mergeStats(null, { scopeKey: 'all:all', windowStart: 1000, windowEnd: 2000, posts: 1 });
  writeStats(file, first);
  const second = mergeStats(readStats(file), { scopeKey: 'all:all', windowStart: 2000, windowEnd: 3000, posts: 2 });
  writeStats(file, second);
  assert.equal(readStats(file).scopes[0].posts, 2);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('malformed realtime files are treated as unavailable', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-realtime-'));
  const file = path.join(directory, 'community-realtime-stats.json');
  fs.writeFileSync(file, '{broken');
  assert.equal(readStats(file), null);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('older windows cannot replace a newer scope result', () => {
  const newer = mergeStats(null, { scopeKey: 'all:all', windowStart: 2000, windowEnd: 3000, posts: 3 });
  const older = mergeStats(newer, { scopeKey: 'all:all', windowStart: 1000, windowEnd: 2000, posts: 1 });
  assert.equal(older.scopes[0].posts, 3);
});

test('Flink analytics SQL de-duplicates event IDs before window aggregation', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'streaming', 'flink', 'community-analytics.sql'), 'utf8');
  assert.match(sql, /table\.exec\.state\.ttl/);
  assert.match(sql, /ROW_NUMBER\(\) OVER \(PARTITION BY eventId ORDER BY eventTime\)/);
  assert.match(sql, /TUMBLE\(TABLE unique_community_events/);
});
