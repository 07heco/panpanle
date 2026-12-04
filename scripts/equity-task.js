const path = require('node:path');
const { rebuildAll } = require('../backend/modules/equity-rebuild');
const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(__dirname, '..', 'data'));
const tradeDir = path.join(dataDir, 'state', 'trade');
const dry = process.argv.includes('--dry-run') || process.argv.includes('--dry');
const results = rebuildAll(tradeDir, { write: !dry, before: process.env.PANPANLE_REBUILD_BEFORE || '' });
console.log(JSON.stringify({ dryRun: dry, tradeDir, results }, null, 2));
