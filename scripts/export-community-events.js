#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function args(argv) {
  const result = {};
  for (let index = 2; index < argv.length; index++) {
    const value = argv[index];
    if (!value.startsWith('--')) continue;
    result[value.slice(2)] = argv[index + 1]?.startsWith('--') ? true : argv[++index];
  }
  if (!result.input || !result.output) throw new Error('用法：node export-community-events.js --input <community.json> --output <dir>');
  return result;
}

function cleanScope(value) {
  return typeof value === 'string' && /^(all|stock|industry|region)$/.test(value) ? value : '';
}

function cleanKey(value) {
  return typeof value === 'string' && value.length <= 80 && /^[\w.:-]*$/.test(value) ? value : '';
}

function digest(value, salt = '') { return crypto.createHash('sha256').update(salt).update(String(value || '')).digest('hex'); }

function snapshotRows(file, salt) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = [];
  for (const [scopeKey, posts] of Object.entries(data)) {
    if (!Array.isArray(posts)) continue;
    const split = scopeKey.indexOf(':');
    const scope = split < 0 ? scopeKey : scopeKey.slice(0, split);
    const key = split < 0 ? '' : scopeKey.slice(split + 1);
    for (const post of posts) {
      if (!post || post.hidden || typeof post.id !== 'string' || typeof post.user !== 'string') continue;
      const postId = digest(post.id);
      const time = Number(post.time) || 0;
      rows.push({ ts: time, action: 'post', userId: digest(post.user, salt), scope: cleanScope(scope), key: cleanKey(key), postId, targetId: '', contentLength: typeof post.text === 'string' ? Math.min(post.text.length, 1000) : 0, durationMinutes: 0 });
      for (const user of new Set(Array.isArray(post.likes) ? post.likes : [])) rows.push({ ts: time, action: 'like', userId: digest(user, salt), scope: cleanScope(scope), key: cleanKey(key), postId, targetId: '', contentLength: 0, durationMinutes: 0 });
      for (const comment of Array.isArray(post.comments) ? post.comments : []) {
        if (!comment || typeof comment.user !== 'string') continue;
        rows.push({ ts: Number(comment.time) || time, action: 'comment', userId: digest(comment.user, salt), scope: cleanScope(scope), key: cleanKey(key), postId, targetId: '', contentLength: typeof comment.text === 'string' ? Math.min(comment.text.length, 500) : 0, durationMinutes: 0 });
      }
    }
  }
  return rows;
}

function exportEvents(input, output) {
  let rows;
  let invalid = 0;
  const runSalt = crypto.randomBytes(32).toString('hex');
  try { rows = snapshotRows(input, runSalt); } catch { rows = []; invalid = 1; }
  const actionOrder = { post: 0, like: 1, comment: 2 };
  rows.sort((left, right) => left.ts - right.ts || (actionOrder[left.action] ?? 3) - (actionOrder[right.action] ?? 3) || left.action.localeCompare(right.action));
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'events.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''), { encoding: 'utf8' });
  const actions = {};
  for (const row of rows) actions[row.action] = (actions[row.action] || 0) + 1;
  const manifest = { version: 1, generatedAt: Date.now(), input: path.basename(input), rows: rows.length, invalidLines: invalid,
    range: rows.length ? [rows[0].ts, rows.at(-1).ts] : [], actions, privacy: 'user identifiers are hashed; full content and report reasons are not exported' };
  fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8' });
  return manifest;
}

function validateExport(output) {
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'), 'utf8'));
  const rows = fs.readFileSync(path.join(output, 'events.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  if (rows.length !== manifest.rows) throw new Error('row count does not match manifest');
  for (const row of rows) {
    if (!Number.isFinite(row.ts) || typeof row.action !== 'string' || !/^[a-f0-9]{64}$/.test(row.userId)
      || (row.postId && !/^[a-f0-9]{64}$/.test(row.postId)) || 'text' in row) throw new Error('invalid exported event');
  }
  return manifest;
}

if (require.main === module) {
  try {
    const checkAt = process.argv.indexOf('--check');
    if (checkAt >= 0) {
      const manifest = validateExport(path.resolve(process.argv[checkAt + 1]));
      console.log(JSON.stringify({ valid: true, rows: manifest.rows }));
      process.exit(0);
    }
    const options = args(process.argv);
    const manifest = exportEvents(path.resolve(options.input), path.resolve(options.output), options);
    console.log(JSON.stringify(manifest));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { exportEvents, validateExport, snapshotRows };
