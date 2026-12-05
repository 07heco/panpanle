const path = require('node:path');
const { Kafka } = require('kafkajs');
const { mergeStats, readStats, writeStats } = require('./lib/realtime-stats');

function settings(env = process.env) {
  const dataDir = path.resolve(env.PANPANLE_DATA_DIR || path.resolve(__dirname, '..', 'data'));
  return {
    dataDir,
    brokers: String(env.PANPANLE_KAFKA_BROKERS || '127.0.0.1:9092').split(',').map(value => value.trim()).filter(Boolean),
    topic: env.PANPANLE_KAFKA_ANALYTICS_TOPIC || 'community.analytics.v1',
    groupId: env.PANPANLE_KAFKA_ANALYTICS_GROUP || 'panpanle-community-realtime-results',
    clientId: env.PANPANLE_KAFKA_RESULT_CLIENT_ID || 'panpanle-community-result-consumer',
    outputFile: path.resolve(env.PANPANLE_REALTIME_STATS_FILE || path.join(dataDir, 'community-realtime-stats.json')),
    fromBeginning: env.PANPANLE_STREAM_FROM_BEGINNING === '1',
  };
}

function processAnalyticsMessage(messageValue, stats, outputFile) {
  let value;
  try { value = JSON.parse(messageValue?.toString('utf8') || ''); }
  catch { return stats; }

  let nextStats;
  try { nextStats = mergeStats(stats, value); }
  catch (error) {
    console.error('[community-result-consumer]', error.message);
    return stats;
  }
  writeStats(outputFile, nextStats);
  return nextStats;
}

async function run(options = {}) {
  const config = { ...settings(), ...options };
  const kafka = new Kafka({ clientId: config.clientId, brokers: config.brokers });
  const consumer = kafka.consumer({ groupId: config.groupId });
  await consumer.connect();
  await consumer.subscribe({ topic: config.topic, fromBeginning: config.fromBeginning });
  let stats = readStats(config.outputFile) || { version: 1, engine: 'flink-kafka', generatedAt: 0, scopes: [] };
  await consumer.run({
    eachMessage: async ({ message }) => {
      stats = processAnalyticsMessage(message.value, stats, config.outputFile);
    },
  });
}

if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { processAnalyticsMessage, run, settings };
