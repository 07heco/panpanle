const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { processAnalyticsMessage } = require('../result-consumer');

test('result consumer propagates stats file write failures for Kafka retry', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panpanle-result-consumer-'));
  const outputFile = path.join(directory, 'stats.json');
  fs.mkdirSync(outputFile);
  const message = Buffer.from(JSON.stringify({
    scopeKey: 'all:all', windowStart: 1000, windowEnd: 2000, posts: 1,
  }));

  try {
    assert.throws(() => processAnalyticsMessage(message, { version: 1, engine: 'flink-kafka', generatedAt: 0, scopes: [] }, outputFile));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
