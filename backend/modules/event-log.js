const fs = require('node:fs');
const path = require('node:path');

const EVENT_NAMES = new Set([
  'register', 'login', 'logout', 'password', 'profile', 'post', 'comment', 'remove', 'restore',
  'community',
]);

function cleanUser(value) {
  return String(value == null ? '' : value).replace(/[\r\n\t]/g, ' ').slice(0, 40);
}

function cleanEvent(event) {
  const value = String(event == null ? '' : event).trim();
  return EVENT_NAMES.has(value) ? value : 'unknown';
}

function safeRecord(record) {
  const result = { ts: Number(record?.ts) || Date.now(), event: cleanEvent(record?.event) };
  if (record?.user != null) result.user = cleanUser(record.user);
  for (const key of ['ok', 'reason', 'ip', 'ua', 'scope', 'key', 'fields', 'count', 'kicked', 'actor',
    'action', 'postId', 'targetId', 'durationMinutes', 'contentLength']) {
    if (record?.[key] !== undefined) result[key] = record[key];
  }
  return result;
}

function createEventLog(file, options = {}) {
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 8 * 1024 * 1024;
  const rotate = options.rotate !== false;

  function rotateIfNeeded() {
    if (!rotate) return;
    try {
      if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.${Date.now()}`);
    } catch {
      // The log may not exist yet.
    }
  }

  function append(record) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      rotateIfNeeded();
      const safe = safeRecord(record);
      fs.appendFileSync(file, JSON.stringify(safe) + '\n', { mode: 0o600 });
      return safe;
    } catch {
      return null;
    }
  }

  function read(options = {}) {
    const limit = Math.max(1, Math.min(Number(options.limit) || 200, 5000));
    const files = [];
    try {
      files.push(...fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(path.basename(file) + '.')).map(name => path.join(path.dirname(file), name)).sort(), file);
    } catch { return { total: 0, list: [] }; }
    const list = [];
    for (const source of files) {
      let raw;
      try { raw = fs.readFileSync(source, 'utf8'); } catch { continue; }
      for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const item = JSON.parse(line);
        if (options.user && item.user !== options.user) continue;
        if (options.event && item.event !== options.event) continue;
        if (options.ok !== undefined && item.ok !== (options.ok === true || options.ok === 'true')) continue;
        if (options.since && Number(item.ts) < Number(options.since)) continue;
        if (options.until && Number(item.ts) > Number(options.until)) continue;
        list.push(item);
      } catch {
        // A truncated JSONL line must not hide the remaining events.
      }
      }
    }
    return { total: list.length, list: list.slice(-limit) };
  }

  return { append, read, file };
}

module.exports = { EVENT_NAMES, cleanUser, cleanEvent, safeRecord, createEventLog };
