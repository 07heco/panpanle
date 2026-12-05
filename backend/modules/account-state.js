const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { tradePerformance } = require('./trade-performance');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temp, file);
}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const arrays = (value, fields) => fields.every(field => value[field] == null || Array.isArray(value[field]));
const stockId = /^\d{1,2}\.\d{6}$/;
const isIndex = secid => /^(?:1\.000|0\.(?:399|899))\d{3}$/.test(secid);
const details = value => record(value) && typeof value.name === 'string' && value.name.length <= 100;
const validTrade = value => record(value) && Number.isFinite(value.cash) && value.cash >= 0
  && (value.capital == null || (Number.isFinite(value.capital) && value.capital > 0))
  && (value.positions == null || (record(value.positions) && Object.entries(value.positions).every(([code, position]) => (
    stockId.test(code) && record(position) && Number.isSafeInteger(position.shares) && position.shares >= 0
    && ['mktValue', 'price', 'cost', 'frozen', 'todayBuy'].every(field => position[field] == null || Number.isFinite(position[field]))
    && (position.name == null || details(position))
  ))))
  && arrays(value, ['orders', 'pending', 'trades', 'equity', 'intraday'])
  && ['orders', 'pending', 'trades'].every(field => (value[field] || []).every(entry => (
    record(entry) && stockId.test(entry.secid) && ['B', 'S'].includes(entry.side)
    && Number.isFinite(entry.price) && Number.isSafeInteger(entry.shares)
    && (entry.name == null || details(entry))
  )))
  && (value.equity || []).every(point => record(point) && typeof point.d === 'string' && Number.isFinite(point.v))
  && (value.intraday || []).every(point => record(point) && Number.isFinite(point.t) && Number.isFinite(point.v));

const validWatchlist = value => Array.isArray(value) && value.length <= 100
  && new Set(value.map(board => board?.id)).size === value.length
  && value.every(board => details(board) && typeof board.id === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(board.id)
    && Array.isArray(board.stocks) && board.stocks.length <= 500
    && board.stocks.every(stock => record(stock) && stockId.test(stock.s)
      && ['n', 't', 'c'].every(field => stock[field] == null || (typeof stock[field] === 'string' && stock[field].length <= 100))));

const accountDigest = user => crypto.createHash('sha256').update(user).digest('hex');
const legacyName = user => user.replace(/[^\w.-]/g, '_');
const TRADE_HISTORY_LIMIT = 50;

function addedRecords(previous, next) {
  const offset = next.length - previous.length;
  return offset >= 0 && previous.every((entry, i) => isDeepStrictEqual(entry, next[offset + i]))
    ? next.slice(0, offset) : null;
}

function sameOrder(entry, order) {
  return entry.secid === order.secid && entry.side === order.side && entry.shares === order.shares
    && (entry.orderId == null || entry.orderId === order.id);
}

function isCancellation(entry, order) {
  return (entry.status === '已撤单' || entry.status === '未成交')
    && sameOrder(entry, order) && entry.t === order.t && entry.price === order.price;
}

function preservesTradeRecords(previous, next) {
  if (!previous) return true;
  const trades = addedRecords(previous.trades || [], next.trades || []);
  const orders = addedRecords(previous.orders || [], next.orders || []);
  if (!trades || !orders) return false;

  // A position may disappear after a full sale, including several partial fills in one save.
  const sold = new Map();
  for (const trade of trades) {
    if (trade.side === 'S') sold.set(trade.secid, (sold.get(trade.secid) || 0) + trade.shares);
  }
  for (const [secid, position] of Object.entries(previous.positions || {})) {
    if (position.shares > (next.positions?.[secid]?.shares || 0) + (sold.get(secid) || 0)) return false;
  }

  const pending = next.pending || [];
  const active = new Set(pending.map(order => order.id));
  const availableTrades = [...trades];
  for (const order of previous.pending || []) {
    const stillPending = order.id == null
      ? pending.some(entry => isDeepStrictEqual(entry, order))
      : active.has(order.id);
    if (stillPending) continue;
    const cancelled = orders.findIndex(entry => isCancellation(entry, order));
    if (cancelled !== -1) {
      orders.splice(cancelled, 1);
      continue;
    }
    const filled = availableTrades.findIndex(entry => sameOrder(entry, order));
    if (filled === -1) return false;
    availableTrades.splice(filled, 1);
  }
  return true;
}

function addsIndexActivity(previous, next) {
  const cancelled = (previous?.pending || []).filter(order => isIndex(order.secid));
  for (const order of next.pending || []) {
    if (!isIndex(order.secid)) continue;
    const match = cancelled.findIndex(old => isDeepStrictEqual(old, order));
    if (match === -1) return true;
    cancelled.splice(match, 1);
  }
  if (Object.entries(next.positions || {}).some(([secid, position]) =>
    isIndex(secid) && position.shares > (previous?.positions?.[secid]?.shares || 0)
  )) return true;

  const trades = addedRecords(previous?.trades || [], next.trades || []);
  if (trades?.some(entry => isIndex(entry.secid))) return true;
  const orders = addedRecords(previous?.orders || [], next.orders || []);
  return orders?.some(entry => {
    if (!isIndex(entry.secid)) return false;
    const match = cancelled.findIndex(order => isCancellation(entry, order));
    if (match === -1) return true;
    cancelled.splice(match, 1);
    return false;
  });
}

function tradeHistoryDir(current) {
  return current.file.slice(0, -'.json'.length);
}

function saveTrade(current, value, action, restoredFrom) {
  const updatedAt = Date.now();
  const revision = current.revision + 1;
  const history = tradeHistoryDir(current);
  if (current.value !== null) {
    writeJson(path.join(history, current.revision + '.json'), {
      value: current.value, updatedAt: current.updatedAt, archivedAt: updatedAt,
      action: current.action || 'save', restoredFrom: current.restoredFrom,
    });
  }
  writeJson(current.file, { revision, value, updatedAt, action, restoredFrom });
  const expired = revision - TRADE_HISTORY_LIMIT - 1;
  if (expired >= 0) {
    try {
      fs.rmSync(path.join(history, expired + '.json'), { force: true });
    } catch {
      console.warn('[trade] 历史存档清理失败');
    }
  }
  return revision;
}

function versionConflict(res, field, current) {
  return res.json({ code: 2, msg: '另一设备已更新，请读取最新存档后重试',
    revision: current.revision, [field]: current.value });
}

function mountAccountState(app, directory, checkToken, accountNames, importRecentBoardItems) {
  function auditTrade(user, action, revision, restoredFrom) {
    const folder = path.join(directory, 'state', 'trade');
    try {
      fs.mkdirSync(folder, { recursive: true });
      const event = { at: Date.now(), account: accountDigest(user), action, revision, restoredFrom };
      fs.appendFileSync(path.join(folder, '_audit.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 });
    } catch {
      console.warn('[trade] 审计记录写入失败');
    }
  }

  function load(kind, user) {
    const stateFile = path.join(directory, 'state', kind, accountDigest(user) + '.json');
    const saved = readJson(stateFile, undefined);
    if (saved !== undefined) {
      const validate = kind === 'trade' ? validTrade : validWatchlist;
      if (!record(saved) || !Number.isSafeInteger(saved.revision) || saved.revision < 1 || !validate(saved.value)) {
        throw new Error('存档格式无效');
      }
      return { ...saved, file: stateFile };
    }
    if (kind === 'watchlist') return { file: stateFile, value: null, revision: 0 };

    const filename = legacyName(user);
    const legacy = path.join(directory, 'trade', filename + '.json');
    if (!fs.existsSync(legacy)) return { file: stateFile, value: null, revision: 0 };
    const matching = accountNames().filter(name => legacyName(name).toLowerCase() === filename.toLowerCase());
    if (matching.length !== 1) {
      return { file: stateFile, value: null, revision: 0, legacyConflict: true };
    }
    const value = readJson(legacy, null);
    if (!validTrade(value)) throw new Error('旧版存档格式无效');
    return { file: stateFile, value, revision: 0 };
  }

  function mount(kind, field, get, set, validate) {
    app.post(get, (req, res) => {
      const user = checkToken(req);
      if (!user) return res.json({ code: 1, msg: '会话已过期' });
      try {
        const current = load(kind, user);
        let recentBoardMigrated = false;
        let recentItems;
        if (kind === 'watchlist' && typeof importRecentBoardItems === 'function' && Array.isArray(current.value)) {
          const migrated = importRecentBoardItems(user, current.value);
          if (migrated.changed) {
            current.value = migrated.boards;
            current.revision++;
            writeJson(current.file, { revision: current.revision, value: current.value });
            recentBoardMigrated = true;
            recentItems = migrated.recentItems;
          }
        }
        const data = { code: 0, [field]: current.value };
        if (req.body.versioned || kind === 'watchlist') data.revision = current.revision;
        if (recentBoardMigrated) {
          data.recentMigrated = true;
          data.recentItems = recentItems;
        }
        if (kind === 'trade' && req.body.performance) data.performance = tradePerformance(current.value);
        if (current.legacyConflict) data.notice = '旧文件可能属于多个账户，已保留原文件。当前账户使用独立存档。';
        res.json(data);
      } catch {
        res.json({ code: 1, msg: '存档读取失败，请重试' });
      }
    });
    app.post(set, (req, res) => {
      const user = checkToken(req);
      if (!user) return res.json({ code: 1, msg: '会话已过期' });
      if (kind === 'trade' && req.body.owner != null && req.body.owner !== user) {
        auditTrade(user, 'reject-owner');
        return res.json({ code: 1, msg: '存档归属与当前账号不一致，请重新登录' });
      }
      const submitted = req.body[field];
      if (!validate(submitted)) return res.json({ code: 1, msg: '存档数据无效' });

      try {
        const current = load(kind, user);
        const expected = req.body.revision;
        const reset = kind === 'trade' && req.body.reset === true;
        const legacyFirstWrite = !reset && expected == null && current.value == null && current.revision === 0;
        if (!legacyFirstWrite && expected !== current.revision) {
          if (kind === 'trade') auditTrade(user, 'reject-revision', current.revision);
          return versionConflict(res, field, current);
        }
        let value = submitted;
        let recentBoardMigrated = false;
        let recentItems;
        if (kind === 'watchlist' && typeof importRecentBoardItems === 'function') {
          const migrated = importRecentBoardItems(user, submitted);
          value = migrated.boards;
          recentBoardMigrated = migrated.changed;
          recentItems = migrated.recentItems;
          if (!validate(value)) return res.json({ code: 1, msg: '存档数据无效' });
        }
        const revision = current.revision + 1;
        if (kind === 'trade') {
          if (reset && (!Number.isSafeInteger(value.capital) || value.capital < 10000 || value.cash !== value.capital
            || Object.keys(value.positions || {}).length
            || ['orders', 'pending', 'trades', 'equity', 'intraday'].some(key => value[key]?.length))) {
            auditTrade(user, 'reject-reset', current.revision);
            return res.json({ code: 1, msg: '重置存档数据无效' });
          }
          if (!reset && !preservesTradeRecords(current.value, value)) {
            auditTrade(user, 'reject-records', current.revision);
            return res.json({ code: 1, reason: 'records', msg: '保存会丢失持仓、委托或成交记录，已恢复服务端存档',
              revision: current.revision, state: current.value });
          }
          if (!reset && addsIndexActivity(current.value, value)) {
            auditTrade(user, 'reject-index', current.revision);
            return res.json({ code: 1, msg: '指数不支持模拟委托，请先选择个股' });
          }
          const action = reset ? 'reset' : 'save';
          saveTrade(current, value, action);
          auditTrade(user, action, revision);
        } else {
          writeJson(current.file, { revision, value });
        }
        const result = legacyFirstWrite ? { code: 0 } : { code: 0, revision };
        if (recentBoardMigrated) {
          result.boards = value;
          result.recentMigrated = true;
          result.recentItems = recentItems;
        }
        res.json(result);
      } catch {
        if (kind === 'trade') auditTrade(user, 'save-failed');
        res.json({ code: 1, msg: '存档保存失败，请重试' });
      }
    });
  }

  mount('trade', 'state', '/api/trade/getstate', '/api/trade/state', validTrade);
  mount('watchlist', 'boards', '/api/watchlist/getstate', '/api/watchlist/state', validWatchlist);

  app.post('/api/trade/history', (req, res) => {
    const user = checkToken(req);
    if (!user) return res.json({ code: 1, msg: '会话已过期' });
    try {
      const current = load('trade', user);
      const versions = [];
      const dir = tradeHistoryDir(current);
      for (let revision = current.revision - 1; revision >= Math.max(0, current.revision - TRADE_HISTORY_LIMIT); revision--) {
        const entry = readJson(path.join(dir, revision + '.json'), null);
        if (entry) versions.push({ revision, at: entry.updatedAt || entry.archivedAt, action: entry.action });
      }
      res.json({ code: 0, revision: current.revision, versions });
    } catch {
      res.json({ code: 1, msg: '存档历史读取失败，请重试' });
    }
  });

  app.post('/api/trade/restore', (req, res) => {
    const user = checkToken(req);
    if (!user) return res.json({ code: 1, msg: '会话已过期' });
    const { owner, revision, targetRevision } = req.body;
    if (owner != null && owner !== user) {
      auditTrade(user, 'reject-owner');
      return res.json({ code: 1, msg: '存档归属与当前账号不一致，请重新登录' });
    }
    try {
      const current = load('trade', user);
      if (revision !== current.revision) {
        auditTrade(user, 'reject-revision', current.revision);
        return versionConflict(res, 'state', current);
      }
      if (!Number.isSafeInteger(targetRevision) || targetRevision < Math.max(0, revision - TRADE_HISTORY_LIMIT)
        || targetRevision >= revision) return res.json({ code: 1, msg: '该历史版本不存在' });
      const selected = readJson(path.join(tradeHistoryDir(current), targetRevision + '.json'), null);
      if (!selected || !validTrade(selected.value)) return res.json({ code: 1, msg: '该历史版本不存在或格式无效' });
      const nextRevision = saveTrade(current, selected.value, 'restore', targetRevision);
      auditTrade(user, 'restore', nextRevision, targetRevision);
      res.json({ code: 0, revision: nextRevision, state: selected.value });
    } catch {
      auditTrade(user, 'restore-failed');
      res.json({ code: 1, msg: '存档恢复失败，请重试' });
    }
  });
  return user => load('trade', user).value;
}

module.exports = { mountAccountState, readJson, writeJson, validTrade, validWatchlist };
