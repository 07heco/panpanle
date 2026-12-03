const crypto = require('node:crypto');
const path = require('node:path');
const { mountAccountState, readJson, writeJson } = require('./account-state');
const { mountCommunity } = require('./community');
const { tradePerformance } = require('./trade-performance');
const { mountRecent } = require('./recent');

module.exports = function mountAccounts(app, root) {
  // ===== 服务端账户体系：注册 / 登录 / 会话 / 改密 =====
  // 密码安全：客户端发送 SHA-256(密码)，服务端再加随机盐散列后落盘，明文密码任何一端都不留存
  // 会话：随机 token 落盘 data/sessions.json，7 天有效；跨浏览器/设备用同一账号登录即可

  const ACC_DIR = process.env.PANPANLE_DATA_DIR ? path.resolve(process.env.PANPANLE_DATA_DIR) : path.join(root, 'data');
  const ACC_FILE = path.join(ACC_DIR, 'accounts.json');
  const SES_FILE = path.join(ACC_DIR, 'sessions.json');
  const SESSION_TTL = 7 * 24 * 3600 * 1000;   // 会话有效期：7 天

  const accounts = Object.assign(Object.create(null), readJson(ACC_FILE, {}));
  const sessions = Object.assign(Object.create(null), readJson(SES_FILE, {}));
  const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
  const saveAccounts = () => writeJson(ACC_FILE, accounts);
  const saveSessions = () => writeJson(SES_FILE, sessions);

  // 清理过期会话
  function cleanSessions() {
    const now = Date.now();
    let changed = false;
    for (const t of Object.keys(sessions)) {
      if (!sessions[t] || sessions[t].expires < now) { delete sessions[t]; changed = true; }
    }
    if (changed) saveSessions();
  }

  function checkToken(req) {
    const t = req.body && req.body.token;
    const s = typeof t === 'string' && sessions[t];
    if (!s || s.expires < Date.now()) return null;
    return s.user;
  }

  const USER_RE = /^[\w\u4e00-\u9fa5]{2,20}$/;
  const pwdErr = h => (!h || !/^[0-9a-f]{64}$/i.test(h)) ? '密码格式异常' : null;

  app.post('/api/user/register', async (req, res) => {
    const u = String((req.body && req.body.user) || '').trim();
    const h = req.body && req.body.hash;
    if (!USER_RE.test(u)) return res.json({ code: 1, msg: '用户名须为 2~20 位字母/数字/下划线/中文' });
    if (pwdErr(h)) return res.json({ code: 1, msg: '密码至少 6 位' });
    if (accounts[u]) return res.json({ code: 1, msg: '该用户名已被注册' });
    const salt = crypto.randomBytes(16).toString('hex');
    accounts[u] = { salt, hash: sha(salt + h), created: Date.now() };
    saveAccounts();
    const token = crypto.randomBytes(24).toString('hex');
    sessions[token] = { user: u, expires: Date.now() + SESSION_TTL };
    saveSessions();
    res.json({ code: 0, token, user: u });
  });

  app.post('/api/user/login', async (req, res) => {
    const u = String((req.body && req.body.user) || '').trim();
    const h = req.body && req.body.hash;
    const acc = accounts[u];
    if (!acc) return res.json({ code: 1, msg: '用户不存在，请先注册' });
    if (!h || sha(acc.salt + h) !== acc.hash) return res.json({ code: 1, msg: '密码错误' });
    const token = crypto.randomBytes(24).toString('hex');
    sessions[token] = { user: u, expires: Date.now() + SESSION_TTL };
    saveSessions();
    res.json({ code: 0, token, user: u });
  });

  // 会话校验：浏览器持 token 自动登录（跨浏览器/设备共享账号的关键）
  app.post('/api/user/session', (req, res) => {
    cleanSessions();
    const u = checkToken(req);
    if (!u) return res.json({ code: 1, msg: '会话已过期' });
    res.json({ code: 0, user: u });
  });

  app.post('/api/user/logout', (req, res) => {
    const t = req.body && req.body.token;
    if (t && sessions[t]) { delete sessions[t]; saveSessions(); }
    res.json({ code: 0 });
  });

  const loadTrade = mountAccountState(app, ACC_DIR, checkToken, () => Object.keys(accounts));
  mountRecent(app, ACC_DIR, checkToken);
  mountCommunity(app, ACC_DIR, checkToken, accounts, saveAccounts);
  app.post('/api/user/rank/list', (req, res) => {
    const me = checkToken(req);
    if (!me) return res.json({ code: 1, msg: '请先登录查看收益榜' });
    const now = Date.now();
    const list = [];
    for (const [name, account] of Object.entries(accounts)) {
      let state;
      try { state = loadTrade(name); } catch { continue; }
      if (!state) continue;
      const { total, day, week, all } = tradePerformance(state, now);
      list.push({ nickname: account.profile?.nickname || name.slice(0, 1) + '***',
        avatar: account.profile?.avatar || '', me: name === me, total, day, week, all,
        ...(name === me ? { positions: state.positions || {} } : {}) });
    }
    res.json({ code: 0, list });
  });

  app.post('/api/user/password', async (req, res) => {
    const u = checkToken(req);
    if (!u) return res.json({ code: 1, msg: '未登录或会话已过期' });
    const { oldHash, newHash } = req.body || {};
    const acc = accounts[u];
    if (!acc) return res.json({ code: 1, msg: '账户数据异常' });
    if (pwdErr(newHash)) return res.json({ code: 1, msg: '新密码至少 6 位' });
    if (!oldHash || sha(acc.salt + oldHash) !== acc.hash) return res.json({ code: 1, msg: '原密码错误' });
    const salt = crypto.randomBytes(16).toString('hex');
    acc.salt = salt; acc.hash = sha(salt + newHash);
    saveAccounts();
    res.json({ code: 0 });
  });
  cleanSessions();
  return cleanSessions;
};
