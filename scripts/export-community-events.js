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
  if (!result.input || !result.output) throw new Error('用法：node export-community-events.js --input <data-dir> --output <dir> [--since <ts>] [--until <ts>]');
  return result;
}

function filesFor(input) {
  const stat = fs.statSync(input);
  if (stat.isFile()) return [input];
  const base = path.join(input, 'user-events.jsonl');
  const names = fs.existsSync(input) ? fs.readdirSync(input) : [];
  return names.filter(name => name === 'user-events.jsonl' || name.startsWith('user-events.jsonl.'))
    .sort().map(name => path.join(input, name)).concat(fs.existsSync(base) ? [] : []);
}

function cleanScope(value) {
  return typeof value === 'string' && /^(all|stock|industry|region)$/.test(value) ? value : '';
}

function cleanKey(value) {
  return typeof value === 'string' && value.length <= 80 && /^[\w.:-]*$/.test(value) ? value : '';
}

function digest(value) { return crypto.createHash('sha256').update(String(value || '')).digest('hex'); }

function exportEvents(input, output, options = {}) {
  const since = options.since == null ? -Infinity : Number(options.since);
  const until = options.until == null ? Infinity : Number(options.until);
  if (!Number.isFinite(since) && since !== -Infinity) throw new Error('--since 必须是时间戳');
  if (!Number.isFinite(until) && until !== Infinity) throw new Error('--until 必须是时间戳');
  const rows = [];
  let invalid = 0;
  const allowedActions = new Set(['post', 'post_edit', 'post_delete', 'comment', 'comment_delete', 'like', 'unlike',
    'follow', 'unfollow', 'report', 'hide', 'restore', 'mute', 'unmute']);
  for (const file of filesFor(input)) {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch { invalid++; continue; }
      if (record.event !== 'community') continue;
      if (typeof record.action !== 'string' || !allowedActions.has(record.action)) { invalid++; continue; }
      const ts = Number(record.ts);
      if (!Number.isFinite(ts) || ts < since || ts > until) continue;
      rows.push({
        ts, action: record.action, userId: digest(record.user),
        scope: cleanScope(record.scope), key: cleanKey(record.key),
        postId: typeof record.postId === 'string' && /^[a-f0-9]{64}$/.test(record.postId) ? record.postId : '',
        targetId: typeof record.targetId === 'string' && /^[a-f0-9]{64}$/.test(record.targetId) ? record.targetId : '',
        contentLength: Number.isInteger(record.contentLength) ? Math.max(0, Math.min(record.contentLength, 1000)) : 0,
        durationMinutes: Number.isInteger(record.durationMinutes) ? Math.max(0, Math.min(record.durationMinutes, 10080)) : 0,
      });
    }
  }
  rows.sort((left, right) => left.ts - right.ts || left.action.localeCompare(right.action));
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

module.exports = { exportEvents, validateExport };
