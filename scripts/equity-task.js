const path = require('node:path');
const { rebuildAll } = require('../backend/modules/equity-rebuild');
const fs = require('node:fs');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/equity-task.js [--dry-run]');
  process.exit(0);
}
const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(__dirname, '..', 'data'));
const tradeDir = path.join(dataDir, 'state', 'trade');
const dry = process.argv.includes('--dry-run') || process.argv.includes('--dry');
const lockFile = path.join(dataDir, '.equity-rebuild.lock');
let handle;
try {
  fs.mkdirSync(dataDir, { recursive: true });
  handle = fs.openSync(lockFile, 'wx');
  const results = rebuildAll(tradeDir, { write: !dry, keepBackups: 3, before: process.env.PANPANLE_REBUILD_BEFORE || '', today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()), allowToday: process.argv.includes('--allow-today') });
  const output = JSON.stringify({ dryRun: dry, tradeDir, results });
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(dataDir, 'logs', 'equity-task.log'), new Date().toISOString() + ' ' + output + '\n');
  console.log(JSON.stringify({ dryRun: dry, tradeDir, results }, null, 2));
} catch (error) { console.error(error.message); process.exitCode = error.code === 'EEXIST' ? 0 : 1; }
finally { if (handle) { fs.closeSync(handle); fs.unlinkSync(lockFile); } }
