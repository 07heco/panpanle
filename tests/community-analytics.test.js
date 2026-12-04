const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { exportEvents, validateExport } = require('../scripts/export-community-events');

test('community event export filters, redacts and validates its manifest', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-export-'));
  const input = path.join(root, 'data');
  const output = path.join(root, 'out');
  fs.mkdirSync(input);
  const records = [
    { ts: 200, event: 'community', action: 'comment', user: '用户甲', scope: 'stock', key: '1.600519', postId: 'a'.repeat(64), contentLength: 12, text: '不应导出' },
    { ts: 100, event: 'community', action: 'like', user: '用户乙', scope: 'stock', key: '1.600519', postId: 'b'.repeat(64) },
    { ts: 300, event: 'login', user: '用户甲' },
    '{broken json',
  ];
  fs.writeFileSync(path.join(input, 'user-events.jsonl'), records.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'));
  const manifest = exportEvents(input, output, { since: 150, until: 250 });
  assert.equal(manifest.rows, 1);
  assert.equal(manifest.invalidLines, 1);
  const lines = fs.readFileSync(path.join(output, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines[0].action, 'comment');
  assert.match(lines[0].userId, /^[a-f0-9]{64}$/);
  assert.equal(lines[0].postId, 'a'.repeat(64));
  assert.equal('text' in lines[0], false);
  assert.equal(validateExport(output).rows, 1);
  fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({ ...manifest, rows: 2 }));
  assert.throws(() => validateExport(output), /row count/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('community local MapReduce produces scoped heat and a hot-post ranking', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-mapreduce-'));
  const input = path.join(root, 'events.jsonl');
  const output = path.join(root, 'community-stats.json');
  const postId = 'c'.repeat(64);
  const rows = [
    { ts: 100, action: 'post', userId: 'a'.repeat(64), scope: 'stock', key: '1.600519', postId },
    { ts: 110, action: 'comment', userId: 'b'.repeat(64), scope: 'stock', key: '1.600519', postId },
    { ts: 120, action: 'like', userId: 'b'.repeat(64), scope: 'stock', key: '1.600519', postId },
    { ts: 125, action: 'unlike', userId: 'b'.repeat(64), scope: 'stock', key: '1.600519', postId },
    { ts: 130, action: 'report', userId: 'c'.repeat(64), scope: 'stock', key: '1.600519', postId: 'd'.repeat(64) },
    { ts: 140, action: 'post', userId: 'e'.repeat(64), scope: 'industry', key: 'BK1', postId: 'f'.repeat(64) },
    { ts: 150, action: 'hide', userId: '9'.repeat(64), scope: 'industry', key: 'BK1', postId: 'f'.repeat(64) },
  ];
  fs.writeFileSync(input, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const run = spawnSync('python', ['hadoop/community/run_local.py', '--input', input, '--output', output], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.equal(result.engine, 'local-mapreduce');
  assert.equal(result.scopes.length, 2);
  assert.equal(result.scopes[0].scopeKey, 'stock:1.600519');
  assert.deepEqual({ posts: result.scopes[0].posts, comments: result.scopes[0].comments, likes: result.scopes[0].likes, participants: result.scopes[0].participants, score: result.scopes[0].score },
    { posts: 1, comments: 1, likes: 0, participants: 2, score: 9 });
  assert.equal(result.hotPosts[0].postId, postId);
  assert.equal(result.hotPosts.some(row => row.postId === 'f'.repeat(64)), false);
  fs.rmSync(root, { recursive: true, force: true });
});
