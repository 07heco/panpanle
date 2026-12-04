const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
