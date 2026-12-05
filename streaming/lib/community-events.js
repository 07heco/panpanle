const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const EVENT_FILE = 'user-events.jsonl';
const ACTIONS = new Set(['post', 'comment', 'like']);
const SCOPES = new Set(['all', 'stock', 'industry', 'region']);

function hashUser(user, salt) {
  if (typeof salt !== 'string' || salt.length < 16) {
    throw new Error('PANPANLE_STREAM_USER_SALT must contain at least 16 characters');
  }
  return crypto.createHmac('sha256', salt).update(user).digest('hex');
}

function createEventId(sourceIdentity, offset, line) {
  return crypto.createHash('sha256')
    .update(sourceIdentity)
    .update(':')
    .update(String(offset))
    .update(':')
    .update(line)
    .digest('hex');
}

function normalizeCommunityEvent(line, sourceIdentity, offset, salt) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || value.event !== 'community' || !ACTIONS.has(value.action)) return null;

  const eventTime = Number(value.ts);
  const user = typeof value.user === 'string' ? value.user : '';
  const scope = SCOPES.has(value.scope) ? value.scope : 'all';
  const key = typeof value.key === 'string' ? value.key.slice(0, 80) : '';
  if (!Number.isFinite(eventTime) || eventTime <= 0 || !user) return null;

  return {
    eventId: createEventId(sourceIdentity, offset, line),
    eventTs: eventTime,
    action: value.action,
    scope,
    key,
    scopeKey: scope === 'all' ? 'all:all' : `${scope}:${key}`,
    postId: typeof value.postId === 'string' ? value.postId : '',
    userHash: hashUser(user, salt),
  };
}

function listEventFiles(dataDir) {
  let names;
  try {
    names = fs.readdirSync(dataDir);
  } catch {
    return [];
  }
  return names
    .filter(name => name === EVENT_FILE || name.startsWith(`${EVENT_FILE}.`))
    .sort((left, right) => {
      if (left === EVENT_FILE) return 1;
      if (right === EVENT_FILE) return -1;
      return left.localeCompare(right);
    })
    .map(name => path.join(dataDir, name));
}

function readFileEvents(file, cursor, salt) {
  const fileStat = fs.statSync(file);
  const previousOffset = Number(cursor?.offset) || 0;
  const identity = `${fileStat.dev}:${fileStat.ino}`;
  const replaced = cursor?.identity && cursor.identity !== identity;
  if (!replaced && Number(cursor?.size) === fileStat.size && Number(cursor?.mtimeMs) === fileStat.mtimeMs) {
    return { events: [], checkpoints: [], cursor: { identity, offset: previousOffset, size: fileStat.size, mtimeMs: fileStat.mtimeMs } };
  }
  const buffer = fs.readFileSync(file);
  const start = !replaced && previousOffset <= buffer.length ? previousOffset : 0;
  const remainder = buffer.subarray(start);
  const end = remainder.lastIndexOf(0x0a);
  if (end < 0) return { events: [], checkpoints: [], cursor: { identity, offset: start, size: buffer.length, mtimeMs: fileStat.mtimeMs } };

  const complete = remainder.subarray(0, end + 1);
  const events = [];
  const checkpoints = [];
  let offset = start;
  const lines = complete.toString('utf8').slice(0, -1).split('\n');
  for (const lineBuffer of lines) {
    const nextOffset = offset + Buffer.byteLength(lineBuffer, 'utf8') + 1;
    if (lineBuffer) {
      const event = normalizeCommunityEvent(lineBuffer, identity, offset, salt);
      if (event) {
        events.push(event);
        checkpoints.push({ identity, offset: nextOffset, size: nextOffset, mtimeMs: fileStat.mtimeMs });
      }
    }
    offset = nextOffset;
  }
  return { events, checkpoints, cursor: { identity, offset, size: buffer.length, mtimeMs: fileStat.mtimeMs } };
}

function readNewCommunityEvents(dataDir, state, salt) {
  const files = listEventFiles(dataDir);
  const cursors = { ...(state?.files || {}) };
  const events = [];
  const checkpoints = [];
  for (const file of files) {
    const name = path.basename(file);
    const stat = fs.statSync(file);
    const identity = `${stat.dev}:${stat.ino}`;
    const cursor = cursors[name] || Object.values(cursors).find(item => item?.identity === identity);
    const result = readFileEvents(file, cursor, salt);
    for (let index = 0; index < result.events.length; index += 1) {
      cursors[name] = result.checkpoints[index];
      events.push(result.events[index]);
      checkpoints.push({ version: 1, files: { ...cursors } });
    }
    cursors[name] = result.cursor;
  }
  return { events, checkpoints, state: { version: 1, files: cursors } };
}

module.exports = {
  ACTIONS,
  EVENT_FILE,
  createEventId,
  hashUser,
  listEventFiles,
  normalizeCommunityEvent,
  readFileEvents,
  readNewCommunityEvents,
};
