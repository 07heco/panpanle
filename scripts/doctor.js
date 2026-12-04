const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(__dirname, '..', 'data'));
if (process.argv.includes('--help') || process.argv.includes('-h')) { console.log('Usage: node scripts/doctor.js [--json] [--quiet]'); process.exit(0); }
const items = [];
const add = (level, name, detail) => items.push({ level, name, detail });
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

if (!fs.existsSync(dataDir)) add('warn', '数据目录', '尚未创建');
else add('ok', '数据目录', dataDir);
const accounts = read(path.join(dataDir, 'accounts.json'));
if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts)) add('err', '账户表', 'accounts.json 不存在或无法解析');
else {
  const names = Object.keys(accounts);
  const deleted = names.filter(user => accounts[user]?.deletedAt).length;
  const empty = names.filter(user => !accounts[user]?.profile && !accounts[user]?.lastLogin).length;
  add('ok', '账户表', `${names.length} 个账号，已注销 ${deleted} 个，空账户 ${empty} 个`);
}
const sessions = read(path.join(dataDir, 'sessions.json'));
if (sessions && typeof sessions === 'object') {
  const expired = Object.values(sessions).filter(item => !item || Number(item.expires) < Date.now()).length;
  const orphan = Object.values(sessions).filter(item => !item || !accounts?.[item.user]).length;
  add(expired || orphan ? 'warn' : 'ok', '会话表', `${Object.keys(sessions).length} 条，过期 ${expired} 条，孤儿 ${orphan} 条`);
} else add('ok', '会话表', '尚未生成');
const tradeDir = path.join(dataDir, 'state', 'trade');
const tradeFiles = fs.existsSync(tradeDir) ? fs.readdirSync(tradeDir).filter(name => /^[a-f0-9]{64}\.json$/i.test(name)) : [];
let invalid = 0;
for (const name of tradeFiles) if (!read(path.join(tradeDir, name))) invalid += 1;
const accountDigests = new Set(Object.keys(accounts || {}).map(user => crypto.createHash('sha256').update(user).digest('hex')));
const orphanTrades = tradeFiles.filter(name => !accountDigests.has(name.slice(0, -5))).length;
add(invalid ? 'err' : orphanTrades ? 'warn' : 'ok', '交易存档', `${tradeFiles.length} 份，可解析 ${tradeFiles.length - invalid} 份，孤儿 ${orphanTrades} 份`);
if (fs.existsSync(tradeDir)) {
  const backups = fs.readdirSync(tradeDir).filter(name => name.includes('.bak-equity-'));
  const temps = fs.readdirSync(tradeDir).filter(name => name.endsWith('.tmp'));
  add(backups.length > 3 ? 'warn' : 'ok', '净值备份', `${backups.length} 个备份，临时文件 ${temps.length} 个`);
}
const eventFile = path.join(dataDir, 'user-events.jsonl');
if (fs.existsSync(eventFile) || fs.existsSync(dataDir)) {
  const rawFiles = fs.readdirSync(dataDir).filter(name => name === 'user-events.jsonl' || name.startsWith('user-events.jsonl.'));
  let bad = 0; let total = 0; let orphan = 0;
  for (const name of rawFiles) for (const line of fs.readFileSync(path.join(dataDir, name), 'utf8').split('\n').filter(Boolean)) {
    total += 1;
    try { const item = JSON.parse(line); if (item.user && !accounts?.[item.user]) orphan += 1; } catch { bad += 1; }
  }
  add(bad || orphan ? 'warn' : 'ok', '账户事件', `${total} 条，坏行 ${bad} 条，孤儿 ${orphan} 条，轮转文件 ${Math.max(0, rawFiles.length - 1)} 个`);
} else add('ok', '账户事件', '尚未生成');
const asJson = process.argv.includes('--json');
const quiet = process.argv.includes('--quiet');
if (asJson) console.log(JSON.stringify({ dataDir, items, summary: { ok: items.filter(x => x.level === 'ok').length, warn: items.filter(x => x.level === 'warn').length, err: items.filter(x => x.level === 'err').length } }, null, 2));
else for (const item of items) if (!quiet || item.level !== 'ok') console.log(`${item.level === 'ok' ? 'OK' : item.level === 'warn' ? 'WARN' : 'ERROR'} ${item.name}: ${item.detail}`);
process.exitCode = items.some(item => item.level === 'err') ? 1 : 0;
