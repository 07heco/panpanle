const fs = require('node:fs');
const path = require('node:path');
const { createEventLog } = require('../backend/modules/event-log');
const user = process.argv[2];
if (!user || process.argv.includes('--help')) { console.log('Usage: node scripts/user-report.js <account> [--json]'); process.exit(user ? 0 : 2); }
const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(__dirname, '..', 'data'));
const accounts = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8'));
if (!accounts[user]) { console.error('账号不存在'); process.exit(1); }
const events = createEventLog(path.join(dataDir, 'user-events.jsonl')).read({ user, limit: 5000 }).list;
const tradeDir = path.join(dataDir, 'state', 'trade');
const report = { user, deletedAt: accounts[user].deletedAt || 0, created: accounts[user].created || 0, lastLogin: accounts[user].lastLogin || 0, loginCount: accounts[user].loginCount || 0, events: events.length, eventTypes: [...new Set(events.map(item => item.event))], tradeFiles: fs.existsSync(tradeDir) ? fs.readdirSync(tradeDir).filter(name => /^[a-f0-9]{64}\.json$/i.test(name)).length : 0 };
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else console.log(`账号 ${user}\n状态：${report.deletedAt ? '已注销' : '正常'}\n事件：${report.events} 条\n存档：${report.tradeFiles} 份`);
