const fs = require('node:fs');
const path = require('node:path');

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
  add(expired ? 'warn' : 'ok', '会话表', `${Object.keys(sessions).length} 条，过期 ${expired} 条`);
} else add('ok', '会话表', '尚未生成');
const tradeDir = path.join(dataDir, 'state', 'trade');
const tradeFiles = fs.existsSync(tradeDir) ? fs.readdirSync(tradeDir).filter(name => /^[a-f0-9]{64}\.json$/i.test(name)) : [];
let invalid = 0;
for (const name of tradeFiles) if (!read(path.join(tradeDir, name))) invalid += 1;
add(invalid ? 'err' : 'ok', '交易存档', `${tradeFiles.length} 份，可解析 ${tradeFiles.length - invalid} 份`);
if (fs.existsSync(tradeDir)) {
  const backups = fs.readdirSync(tradeDir).filter(name => name.includes('.bak-equity-'));
  const temps = fs.readdirSync(tradeDir).filter(name => name.endsWith('.tmp'));
  add(backups.length > 3 ? 'warn' : 'ok', '净值备份', `${backups.length} 个备份，临时文件 ${temps.length} 个`);
}
const eventFile = path.join(dataDir, 'user-events.jsonl');
if (fs.existsSync(eventFile)) {
  const lines = fs.readFileSync(eventFile, 'utf8').split('\n').filter(Boolean);
  const bad = lines.filter(line => { try { JSON.parse(line); return false; } catch { return true; } }).length;
  add(bad ? 'warn' : 'ok', '账户事件', `${lines.length} 条，坏行 ${bad} 条`);
} else add('ok', '账户事件', '尚未生成');
const asJson = process.argv.includes('--json');
const quiet = process.argv.includes('--quiet');
if (asJson) console.log(JSON.stringify({ dataDir, items, summary: { ok: items.filter(x => x.level === 'ok').length, warn: items.filter(x => x.level === 'warn').length, err: items.filter(x => x.level === 'err').length } }, null, 2));
else for (const item of items) if (!quiet || item.level !== 'ok') console.log(`${item.level === 'ok' ? 'OK' : item.level === 'warn' ? 'WARN' : 'ERROR'} ${item.name}: ${item.detail}`);
process.exitCode = items.some(item => item.level === 'err') ? 1 : 0;
