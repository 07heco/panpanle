const fs = require('node:fs');
const path = require('node:path');
const { rebuildState } = require('../backend/modules/equity-rebuild');

const root = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(__dirname, '..', 'data'));
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/rebuild-equity.js [--dry-run]');
  process.exit(0);
}
const tradeDir = path.join(root, 'state', 'trade');
const dry = process.argv.includes('--dry-run') || process.argv.includes('--dry');
const files = fs.existsSync(tradeDir) ? fs.readdirSync(tradeDir).filter(name => /^[a-f0-9]{64}\.json$/i.test(name)) : [];
let changed = 0;
for (const name of files) {
  const file = path.join(tradeDir, name);
  let envelope;
  try { envelope = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { console.log(`${name}: 跳过，存档无法解析`); continue; }
  const result = rebuildState(envelope.value, { before: process.env.PANPANLE_REBUILD_BEFORE || '', today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()), allowToday: process.argv.includes('--allow-today') });
  if (!result.changed) continue;
  changed += 1;
  console.log(`${name}: 补齐 ${result.added} 个净值点${dry ? '（dry-run）' : ''}`);
  if (dry) continue;
  fs.copyFileSync(file, `${file}.bak-equity-${Date.now()}`);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(envelope), { mode: 0o600 });
  fs.renameSync(temp, file);
}
console.log(`扫描 ${files.length} 份存档，${changed} 份${dry ? '将被' : '已'}更新`);
