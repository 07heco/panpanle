const path = require('node:path');
const { rebuildAll } = require('../backend/modules/equity-rebuild');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/equity-task.js [--dry-run]');
  process.exit(0);
}
const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(__dirname, '..', 'data'));
const tradeDir = path.join(dataDir, 'state', 'trade');
const dry = process.argv.includes('--dry-run') || process.argv.includes('--dry');
const results = rebuildAll(tradeDir, { write: !dry, before: process.env.PANPANLE_REBUILD_BEFORE || '', today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()), allowToday: process.argv.includes('--allow-today') });
console.log(JSON.stringify({ dryRun: dry, tradeDir, results }, null, 2));
