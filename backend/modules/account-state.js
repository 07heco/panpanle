const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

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
const details = value => record(value) && typeof value.name === 'string' && value.name.length <= 100;
const validTrade = value => record(value) && Number.isFinite(value.cash) && value.cash >= 0
  && (value.capital == null || (Number.isFinite(value.capital) && value.capital > 0))
  && (value.positions == null || (record(value.positions) && Object.entries(value.positions).every(([code, position]) => (
    stockId.test(code) && record(position) && Number.isSafeInteger(position.shares) && position.shares >= 0
    && ['mktValue', 'price', 'cost', 'frozen', 'todayBuy'].every(field => position[field] == null || Number.isFinite(position[field]))
    && (position.name == null || details(position))
  ))))
  && arrays(value, ['orders', 'pending', 'trades', 'equity'])
  && ['orders', 'pending', 'trades'].every(field => (value[field] || []).every(entry => (
    record(entry) && stockId.test(entry.secid) && ['B', 'S'].includes(entry.side)
    && Number.isFinite(entry.price) && Number.isSafeInteger(entry.shares)
    && (entry.name == null || details(entry))
  )))
  && (value.equity || []).every(point => record(point) && typeof point.d === 'string' && Number.isFinite(point.v));

const validWatchlist = value => Array.isArray(value) && value.length <= 100
  && new Set(value.map(board => board?.id)).size === value.length
  && value.every(board => details(board) && typeof board.id === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(board.id)
    && Array.isArray(board.stocks) && board.stocks.length <= 500
    && board.stocks.every(stock => record(stock) && stockId.test(stock.s)
      && ['n', 't', 'c'].every(field => stock[field] == null || (typeof stock[field] === 'string' && stock[field].length <= 100))));

const legacyName = user => user.replace(/[^\w.-]/g, '_');

function mountAccountState(app, directory, checkToken, accountNames) {
  function load(kind, user) {
    const digest = crypto.createHash('sha256').update(user).digest('hex');
    const stateFile = path.join(directory, 'state', kind, digest + '.json');
    const saved = readJson(stateFile, null);
    if (saved) return { file: stateFile, ...saved };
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
        const data = { code: 0, [field]: current.value };
        if (req.body.versioned || kind === 'watchlist') data.revision = current.revision;
        if (current.legacyConflict) data.notice = '旧文件可能属于多个账户，已保留原文件。当前账户使用独立存档。';
        res.json(data);
      } catch {
        res.json({ code: 1, msg: '存档读取失败，请重试' });
      }
    });
    app.post(set, (req, res) => {
      const user = checkToken(req);
      if (!user) return res.json({ code: 1, msg: '会话已过期' });
      const value = req.body[field];
      if (!validate(value)) return res.json({ code: 1, msg: '存档数据无效' });

      try {
        const current = load(kind, user);
        const expected = req.body.revision;
        const legacyFirstWrite = expected == null && current.value == null && current.revision === 0;
        if (!legacyFirstWrite && expected !== current.revision) {
          return res.json({ code: 2, msg: '另一设备已更新，请读取最新存档后重试',
            revision: current.revision, [field]: current.value });
        }
        const revision = current.revision + 1;
        writeJson(current.file, { revision, value });
        res.json(legacyFirstWrite ? { code: 0 } : { code: 0, revision });
      } catch {
        res.json({ code: 1, msg: '存档保存失败，请重试' });
      }
    });
  }

  mount('trade', 'state', '/api/trade/getstate', '/api/trade/state', validTrade);
  mount('watchlist', 'boards', '/api/watchlist/getstate', '/api/watchlist/state', validWatchlist);
}

module.exports = { mountAccountState, readJson, writeJson };
