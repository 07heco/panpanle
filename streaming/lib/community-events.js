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

function createEventId(fileName, offset, line) {
  return crypto.createHash('sha256')
    .update(fileName)
    .update(':')
    .update(String(offset))
    .update(':')
    .update(line)
    .digest('hex');
}

function normalizeCommunityEvent(line, fileName, offset, salt) {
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
    eventId: createEventId(fileName, offset, line),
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
  const buffer = fs.readFileSync(file);
  const previousOffset = Number(cursor?.offset) || 0;
  const identity = `${fileStat.dev}:${fileStat.ino}`;
  const replaced = cursor?.identity && cursor.identity !== identity;
  const start = !replaced && previousOffset <= buffer.length ? previousOffset : 0;
  const remainder = buffer.subarray(start);
  const end = remainder.lastIndexOf(0x0a);
  if (end < 0) return { events: [], cursor: { identity, offset: start, size: buffer.length } };

  const complete = remainder.subarray(0, end + 1);
  const events = [];
  let offset = start;
  const lines = complete.toString('utf8').slice(0, -1).split('\n');
  for (const lineBuffer of lines) {
    if (lineBuffer) {
      const event = normalizeCommunityEvent(lineBuffer, path.basename(file), offset, salt);
      if (event) events.push(event);
    }
    offset += Buffer.byteLength(lineBuffer, 'utf8') + 1;
  }
  return { events, cursor: { identity, offset, size: buffer.length } };
}

function readNewCommunityEvents(dataDir, state, salt) {
  const files = listEventFiles(dataDir);
  const cursors = { ...(state?.files || {}) };
  const events = [];
  for (const file of files) {
    const name = path.basename(file);
    const stat = fs.statSync(file);
    const identity = `${stat.dev}:${stat.ino}`;
    const cursor = cursors[name] || Object.values(cursors).find(item => item?.identity === identity);
    const result = readFileEvents(file, cursor, salt);
    cursors[name] = result.cursor;
    events.push(...result.events);
  }
  return { events, state: { version: 1, files: cursors } };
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
