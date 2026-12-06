const fs = require('node:fs');

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function readRealtimeStats(file) {
  try {
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!payload || payload.version !== 1 || !Array.isArray(payload.scopes)) return null;
    return {
      engine: String(payload.engine || 'flink-kafka'),
      generatedAt: finite(payload.generatedAt),
      scopes: payload.scopes.filter(item => item && typeof item.scopeKey === 'string').map(item => ({
        scopeKey: item.scopeKey,
        windowStart: finite(item.windowStart),
        windowEnd: finite(item.windowEnd),
        posts: finite(item.posts),
        comments: finite(item.comments),
        likes: finite(item.likes),
        participants: finite(item.participants),
      })),
    };
  } catch {
    return null;
  }
}

module.exports = { readRealtimeStats };
