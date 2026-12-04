const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { validTrade, validWatchlist } = require('../backend/modules/account-state');

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const within = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
};
const ensure = (condition, message) => { if (!condition) throw new Error(message); };

function json(bytes) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('导出包包含无法解析的 JSON，请重新检查源文件'); }
}

// Resolve existing parent junctions before checking a new destination on Windows.
function destinationPath(target) {
  let parent = path.resolve(target);
  const parts = [];
  while (!fs.existsSync(parent)) {
    parts.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  return path.join(fs.realpathSync(parent), ...parts);
}

function checkPending(state) {
  const pending = state.pending || [];
  const ids = new Set();
  for (const order of pending) {
    ensure(typeof order.id === 'string' && order.id && !ids.has(order.id)
      && Number.isFinite(order.t) && order.price > 0 && order.shares > 0, '待成交委托编号或数值无效');
    ids.add(order.id);
    if (order.side === 'B') ensure(Number.isFinite(order.frozen) && order.frozen > 0, '买入委托缺少有效冻结资金');
    else ensure(state.positions?.[order.secid]?.shares >= order.shares, '卖出委托缺少对应持仓');
  }
  for (const [secid, position] of Object.entries(state.positions || {})) {
    const frozen = pending.filter(order => order.side === 'S' && order.secid === secid)
      .reduce((sum, order) => sum + order.shares, 0);
    ensure((position.frozen || 0) === frozen && frozen <= position.shares, '持仓冻结数量与待成交委托不一致');
  }
}

function imageExtension(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new Error('头像图片格式不受当前版本支持');
}

function importUserData(sourceArg, targetArg, { dryRun = false } = {}) {
  const source = fs.realpathSync(sourceArg);
  ensure(fs.statSync(source).isDirectory(), '源目录无效');
  const target = destinationPath(targetArg);
  ensure(!within(source, target) && !within(target, source), '源目录与目标目录不能重叠');
  ensure(!fs.existsSync(target), '目标目录已存在，请指定新的目录；不会覆盖已有数据');
  const manifest = json(fs.readFileSync(path.join(source, 'manifest.json')));
  ensure(manifest?.format === 1 && manifest.kind === 'ppl-users-export'
    && Array.isArray(manifest.files) && manifest.files.length > 0
    && Array.isArray(manifest.users) && manifest.users.length > 0, '导出清单格式不受支持');
  const updatedAt = Date.parse(manifest.exportedAt);
  ensure(Number.isFinite(updatedAt), '导出清单缺少有效导出时间');

  const inputs = new Map();
  const normalized = new Set();
  for (const entry of manifest.files) {
    const rel = entry?.rel;
    ensure(typeof rel === 'string' && rel && !/[\\:]/.test(rel)
      && rel.split('/').every(part => part && part !== '.' && part !== '..')
      && !normalized.has(rel.toLowerCase()), '导出清单包含重复或越界路径');
    normalized.add(rel.toLowerCase());
    const file = path.resolve(source, rel);
    ensure(within(source, file) && fs.existsSync(file) && within(source, fs.realpathSync(file))
      && fs.lstatSync(file).isFile(), '导出清单路径无效或文件缺失');
    const bytes = fs.readFileSync(file);
    ensure(Number.isSafeInteger(entry.size) && bytes.length === entry.size
      && typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(entry.sha256)
      && sha(bytes) === entry.sha256.toLowerCase(), '导出文件大小或 SHA-256 校验失败');
    inputs.set(rel, bytes);
  }

  ensure(inputs.has('accounts.json'), '导出清单缺少账户文件');
  const accounts = json(inputs.get('accounts.json'));
  ensure(record(accounts), '账户文件格式无效');
  const users = manifest.users.map(entry => entry?.user);
  ensure(users.every(user => typeof user === 'string' && /^[\w\u4e00-\u9fa5]{2,20}$/.test(user))
    && new Set(users).size === users.length
    && Object.keys(accounts).length === users.length
    && users.every(user => Object.hasOwn(accounts, user)), '清单用户与账户文件不一致');
  const consumed = new Set(['accounts.json']);
  const output = new Map();
  const addJson = (rel, value) => output.set(rel, Buffer.from(JSON.stringify(value)));
  const report = { dryRun, users: users.length, verifiedFiles: inputs.size, avatars: 0, accounts: [] };

  for (const [index, user] of users.entries()) {
    const account = accounts[user];
    ensure(record(account) && typeof account.salt === 'string' && /^[a-f0-9]{32}$/i.test(account.salt)
      && typeof account.hash === 'string' && /^[a-f0-9]{64}$/i.test(account.hash)
      && Number.isFinite(account.created) && account.created > 0
      && (account.profile == null || record(account.profile)), '账户凭据或注册时间格式无效');
    const digest = sha(user);
    const stats = { index: index + 1, positions: 0, trades: 0, orders: 0, pending: 0, equity: 0, intraday: 0, boards: 0, recent: 0 };
    const tradeFile = `trade/${user}.json`;
    if (inputs.has(tradeFile)) {
      const state = json(inputs.get(tradeFile));
      ensure(validTrade(state), '交易存档不符合当前版本格式');
      ensure(['trades', 'orders'].every(field => (state[field] || []).every(entry => Number.isFinite(entry.t)
        && (entry.fee == null || Number.isFinite(entry.fee)))), '成交或委托时间、费用格式无效');
      checkPending(state);
      addJson(`state/trade/${digest}.json`, { revision: 1, value: state, updatedAt, action: 'import' });
      consumed.add(tradeFile);
      stats.positions = Object.keys(state.positions || {}).length;
      for (const field of ['trades', 'orders', 'pending', 'equity', 'intraday']) stats[field] = (state[field] || []).length;
    }
    const boardFile = `boards/${user}.json`;
    if (inputs.has(boardFile)) {
      const saved = json(inputs.get(boardFile));
      ensure(record(saved) && validWatchlist(saved.boards), '板块存档不符合当前版本格式');
      const boards = saved.boards.filter(board => !['positions', 'recent'].includes(board.kind));
      addJson(`state/watchlist/${digest}.json`, { revision: 1, value: boards });
      consumed.add(boardFile);
      stats.boards = boards.length;
    }
    const recentFile = `recent/${user}.json`;
    if (inputs.has(recentFile)) {
      const saved = json(inputs.get(recentFile));
      const list = saved?.list;
      ensure(Array.isArray(list) && list.length <= 100 && list.every(item => record(item)
        && typeof item.s === 'string' && /^\d{1,2}\.\d{6}$/.test(item.s)
        && !/^(?:1\.000|0\.(?:399|899))\d{3}$/.test(item.s)
        && typeof item.n === 'string' && Number.isFinite(item.at)), '最近浏览存档不符合当前版本格式');
      addJson(`recent/${digest}.json`, list);
      consumed.add(recentFile);
      stats.recent = list.length;
    }
    const avatar = account.profile?.avatar;
    if (avatar) {
      const prefix = '/api/community/img/';
      ensure(typeof avatar === 'string' && avatar.startsWith(prefix), '头像引用格式不受支持');
      const oldName = avatar.slice(prefix.length);
      ensure(oldName && !/[\\/:]/.test(oldName), '头像引用路径无效');
      const imageFile = `community-uploads/${oldName}`;
      const bytes = inputs.get(imageFile);
      ensure(bytes && bytes.length <= 5 * 1024 * 1024, '头像引用缺少清单内的有效图片');
      const filename = randomUUID() + '.' + imageExtension(bytes);
      output.set(`community-uploads/${filename}`, bytes);
      addJson(`community-uploads/${filename}.json`, { user });
      account.profile.avatar = prefix + filename;
      consumed.add(imageFile);
      report.avatars++;
    }
    report.accounts.push(stats);
  }
  ensure(consumed.size === inputs.size, '清单包含尚不支持的数据文件，已停止导入，避免静默遗漏');
  addJson('accounts.json', accounts);
  addJson('sessions.json', {});
  addJson('community.json', {});
  addJson('import-report.json', { ...report, dryRun: false, exportedAt: manifest.exportedAt });
  if (dryRun) return report;

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = fs.mkdtempSync(path.join(path.dirname(target), '.ppl-import-'));
  try {
    for (const [rel, bytes] of output) {
      const file = path.join(temporary, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    }
    ensure(!fs.existsSync(target), '目标目录已存在，请指定新的目录；不会覆盖已有数据');
    fs.renameSync(temporary, target);
  } finally {
    // Only remove this invocation's staging directory, never source or target data.
    if (within(path.dirname(target), temporary) && path.basename(temporary).startsWith('.ppl-import-')) {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/import-user-data.js <source-dir> <new-target-dir> [--dry-run]');
  } else {
    const positional = args.filter(arg => arg !== '--dry-run');
    if (positional.length !== 2 || positional.some(arg => arg.startsWith('--'))) {
      console.error('请指定源目录和新的目标目录；使用 --help 查看说明');
      process.exitCode = 2;
    } else {
      try { console.log(JSON.stringify(importUserData(...positional, { dryRun: args.includes('--dry-run') }), null, 2)); }
      catch (error) { console.error('导入停止：' + error.message); process.exitCode = 1; }
    }
  }
}

module.exports = { importUserData };
