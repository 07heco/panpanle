const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { exportEvents, validateExport } = require('../scripts/export-community-events');

test('community snapshot export includes visible current activity and redacts private fields', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-export-'));
  const input = path.join(root, 'community.json');
  const output = path.join(root, 'out');
  const postId = '7d0cdb34-6841-4d0a-9c0a-21c0d306f8d3';
  fs.writeFileSync(input, JSON.stringify({ 'stock:1.600519': [
    { id: postId, user: '用户甲', text: '不可导出的帖子正文', time: 200, likes: ['用户乙'], comments: [
      { id: 'comment-1', user: '用户乙', text: '不可导出的评论正文', time: 250 },
    ] },
    { id: 'hidden-post', user: '用户丙', text: '隐藏正文', time: 300, likes: [], comments: [], hidden: true },
  ] }));
  const manifest = exportEvents(input, output);
  assert.equal(manifest.rows, 3);
  assert.equal(manifest.invalidLines, 0);
  const lines = fs.readFileSync(path.join(output, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map(row => row.action), ['post', 'like', 'comment']);
  assert.match(lines[0].userId, /^[a-f0-9]{64}$/);
  assert.match(lines[0].postId, /^[a-f0-9]{64}$/);
  assert.equal(lines[1].userId, lines[2].userId);
  assert.equal('text' in lines[0], false);
  assert.equal(JSON.stringify(lines).includes('用户甲'), false);
  assert.equal(JSON.stringify(lines).includes('不可导出'), false);
  assert.equal(JSON.stringify(lines).includes('hidden-post'), false);
  assert.equal(validateExport(output).rows, 3);
  fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({ ...manifest, rows: 4 }));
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
