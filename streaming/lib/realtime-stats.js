const fs = require('node:fs');
const path = require('node:path');

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function timestamp(value) {
  if (Number.isFinite(Number(value))) return Number(value);
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeAnalyticsMessage(value) {
  if (!value || typeof value !== 'object' || typeof value.scopeKey !== 'string' || !value.scopeKey) return null;
  const windowStart = timestamp(value.windowStart);
  const windowEnd = timestamp(value.windowEnd);
  if (!windowStart || !windowEnd || windowEnd < windowStart) return null;
  return {
    scopeKey: value.scopeKey.slice(0, 120),
    windowStart,
    windowEnd,
    posts: finite(value.posts),
    comments: finite(value.comments),
    likes: finite(value.likes),
    participants: finite(value.participants),
  };
}

function readStats(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || value.version !== 1 || !Array.isArray(value.scopes)) return null;
    return {
      version: 1,
      engine: String(value.engine || 'flink-kafka'),
      generatedAt: finite(value.generatedAt),
      scopes: value.scopes.map(normalizeAnalyticsMessage).filter(Boolean),
    };
  } catch {
    return null;
  }
}

function mergeStats(previous, message) {
  const normalized = normalizeAnalyticsMessage(message);
  if (!normalized) throw new Error('invalid analytics message');
  const scopes = new Map((previous?.scopes || []).map(item => [item.scopeKey, item]));
  const current = scopes.get(normalized.scopeKey);
  if (!current || normalized.windowEnd >= current.windowEnd) scopes.set(normalized.scopeKey, normalized);
  return {
    version: 1,
    engine: 'flink-kafka',
    generatedAt: Date.now(),
    scopes: [...scopes.values()].sort((left, right) => left.scopeKey.localeCompare(right.scopeKey)),
  };
}

function writeStats(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(payload) + '\n', 'utf8');
  fs.renameSync(temporary, file);
}

module.exports = { mergeStats, normalizeAnalyticsMessage, readStats, timestamp, writeStats };
