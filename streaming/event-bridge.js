const fs = require('node:fs');
const path = require('node:path');
const { Kafka } = require('kafkajs');
const { readNewCommunityEvents } = require('./lib/community-events');

function settings(env = process.env) {
  const dataDir = path.resolve(env.PANPANLE_DATA_DIR || path.resolve(__dirname, '..', 'data'));
  const brokers = String(env.PANPANLE_KAFKA_BROKERS || '127.0.0.1:9092')
    .split(',').map(value => value.trim()).filter(Boolean);
  return {
    dataDir,
    brokers,
    topic: env.PANPANLE_KAFKA_EVENTS_TOPIC || 'community.events.v1',
    clientId: env.PANPANLE_KAFKA_CLIENT_ID || 'panpanle-community-bridge',
    cursorFile: path.resolve(env.PANPANLE_STREAM_CURSOR_FILE || path.join(dataDir, 'streaming', 'community-events.cursor.json')),
    salt: env.PANPANLE_STREAM_USER_SALT || '',
    pollMs: Math.max(250, Number(env.PANPANLE_STREAM_POLL_MS) || 1000),
    batchSize: Math.max(1, Number(env.PANPANLE_STREAM_BATCH_SIZE) || 500),
  };
}

function loadState(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && value.version === 1 && value.files && typeof value.files === 'object'
      ? value : { version: 1, files: {} };
  } catch {
    return { version: 1, files: {} };
  }
}

function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(state) + '\n', 'utf8');
  fs.renameSync(temporary, file);
}

async function bridgeOnce({ producer, dataDir, cursorFile, topic, salt, batchSize = 500 }) {
  const state = loadState(cursorFile);
  const result = readNewCommunityEvents(dataDir, state, salt);
  for (let start = 0; start < result.events.length; start += batchSize) {
    const batch = result.events.slice(start, start + batchSize);
    await producer.send({
      topic,
      messages: batch.map(event => ({
        key: event.scopeKey,
        value: JSON.stringify(event),
      })),
    });
    saveState(cursorFile, result.checkpoints[start + batch.length - 1]);
  }
  saveState(cursorFile, result.state);
  return { events: result.events.length, files: Object.keys(result.state.files).length };
}

async function run(options = {}) {
  const config = { ...settings(), ...options };
  if (!config.salt || config.salt.length < 16) throw new Error('PANPANLE_STREAM_USER_SALT must contain at least 16 characters');
  const kafka = new Kafka({ clientId: config.clientId, brokers: config.brokers });
  const producer = kafka.producer();
  await producer.connect();
  let stopped = false;
  const stop = () => { stopped = true; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopped) {
      try {
        const result = await bridgeOnce({ producer, ...config });
        if (result.events) console.log(`[community-bridge] published ${result.events} events`);
      } catch (error) {
        console.error('[community-bridge]', error.message);
      }
      if (!stopped) await new Promise(resolve => setTimeout(resolve, config.pollMs));
    }
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await producer.disconnect();
  }
}

if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { bridgeOnce, loadState, run, saveState, settings };
