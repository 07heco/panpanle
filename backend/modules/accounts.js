const crypto = require('node:crypto');
const path = require('node:path');
const { mountAccountState, readJson, writeJson } = require('./account-state');
const { mountCommunity } = require('./community');
const { tradePerformance } = require('./trade-performance');
const { mountRecent } = require('./recent');
const { createEventLog } = require('./event-log');
const { calculateSeries, matchBenchmark } = require('./asset-intraday');

module.exports = function mountAccounts(app, root, resolveMinute = null) {
  // ===== 服务端账户体系：注册 / 登录 / 会话 / 改密 =====
  // 密码安全：客户端发送 SHA-256(密码)，服务端再加随机盐散列后落盘，明文密码任何一端都不留存
  // 会话：随机 token 落盘 data/sessions.json，7 天有效；跨浏览器/设备用同一账号登录即可

  const ACC_DIR = process.env.PANPANLE_DATA_DIR ? path.resolve(process.env.PANPANLE_DATA_DIR) : path.join(root, 'data');
  const ACC_FILE = path.join(ACC_DIR, 'accounts.json');
  const SES_FILE = path.join(ACC_DIR, 'sessions.json');
  const eventLog = createEventLog(path.join(ACC_DIR, 'user-events.jsonl'));
  const requestMeta = req => ({ ip: String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, ''), ua: String(req.headers?.['user-agent'] || '').slice(0, 120) });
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
    const account = accounts[s.user];
    if (!account || account.deletedAt || (s.version || 0) !== (account.sessionVersion || 0)) return null;
    return s.user;
  }

  const USER_RE = /^[\w\u4e00-\u9fa5]{2,20}$/;
  const pwdErr = h => (!h || !/^[0-9a-f]{64}$/i.test(h)) ? '密码格式异常' : null;

  app.post('/api/user/register', async (req, res) => {
    const u = String((req.body && req.body.user) || '').trim();
    const h = req.body && req.body.hash;
    if (!USER_RE.test(u)) { eventLog.append({ event: 'register', user: u, ok: false, reason: 'invalid-user' }); return res.json({ code: 1, msg: '用户名须为 2~20 位字母/数字/下划线/中文' }); }
    if (pwdErr(h)) { eventLog.append({ event: 'register', user: u, ok: false, reason: 'invalid-password' }); return res.json({ code: 1, msg: '密码至少 6 位' }); }
    if (accounts[u]) { eventLog.append({ event: 'register', user: u, ok: false, reason: 'duplicate' }); return res.json({ code: 1, msg: '该用户名已被注册' }); }
    const salt = crypto.randomBytes(16).toString('hex');
    accounts[u] = { salt, hash: sha(salt + h), created: Date.now() };
    saveAccounts();
    const token = crypto.randomBytes(24).toString('hex');
    sessions[token] = { user: u, expires: Date.now() + SESSION_TTL, version: accounts[u].sessionVersion || 0 };
    saveSessions();
    eventLog.append({ event: 'register', user: u, ok: true, ...requestMeta(req) });
    res.json({ code: 0, token, user: u });
  });

  app.post('/api/user/login', async (req, res) => {
    const u = String((req.body && req.body.user) || '').trim();
    const h = req.body && req.body.hash;
    const acc = accounts[u];
    if (!acc) { eventLog.append({ event: 'login', user: u, ok: false, reason: 'no-user' }); return res.json({ code: 1, msg: '用户不存在，请先注册' }); }
    if (acc.deletedAt) { eventLog.append({ event: 'login', user: u, ok: false, reason: 'deleted' }); return res.json({ code: 1, msg: '该账号已注销，如需恢复请联系管理员' }); }
    if (!h || sha(acc.salt + h) !== acc.hash) { eventLog.append({ event: 'login', user: u, ok: false, reason: 'bad-password' }); return res.json({ code: 1, msg: '密码错误' }); }
    const token = crypto.randomBytes(24).toString('hex');
    acc.lastLogin = Date.now();
    acc.loginCount = (acc.loginCount || 0) + 1;
    Object.assign(acc, requestMeta(req));
    saveAccounts();
    sessions[token] = { user: u, expires: Date.now() + SESSION_TTL, version: acc.sessionVersion || 0 };
    saveSessions();
    eventLog.append({ event: 'login', user: u, ok: true, ...requestMeta(req) });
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
    const user = t && sessions[t]?.user;
    if (t && sessions[t]) { delete sessions[t]; saveSessions(); }
    if (user) eventLog.append({ event: 'logout', user, ok: true, ...requestMeta(req) });
    res.json({ code: 0 });
  });

  const recent = mountRecent(app, ACC_DIR, checkToken);
  const loadTrade = mountAccountState(app, ACC_DIR, checkToken, () => Object.keys(accounts), recent.importBoardItems);
  app.post('/api/asset-intraday', async (req, res) => {
    const user = checkToken(req);
    const day = String(req.body?.day || '');
    if (!user) return res.json({ code: 1, msg: '会话已过期', points: [] });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.json({ code: 1, msg: 'day 需为 YYYY-MM-DD', points: [] });
    if (typeof resolveMinute !== 'function') return res.json({ code: 2, msg: '分钟行情服务未配置', points: [] });
    try {
      const state = loadTrade(user);
      if (!state) return res.json({ code: 0, day, source: 'server', points: [], benchmark: [], partial: false, reason: 'empty-account' });
      const secids = new Set(Object.keys(state.positions || {}));
      for (const trade of state.trades || []) {
        if (trade?.secid && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(Number(trade.t))) === day) secids.add(trade.secid);
      }
      const quotes = {};
      for (const secid of secids) if (secid) quotes[secid] = await resolveMinute(secid, day);
      const points = calculateSeries(state, quotes, { day });
      const benchmarkQuotes = await resolveMinute('1.000001', day).catch(() => []);
      const benchmark = matchBenchmark(points, benchmarkQuotes);
      res.json({ code: 0, day, source: 'server', points, benchmark, partial: points.some(point => point.partial), reason: '' });
    } catch (error) {
      res.json({ code: 2, day, source: 'server', points: [], benchmark: [], partial: true, reason: error.message || '分钟行情获取失败' });
    }
  });
  mountCommunity(app, ACC_DIR, checkToken, accounts, saveAccounts, eventLog);
  app.post('/api/user/events', (req, res) => {
    const user = checkToken(req);
    if (!user) return res.json({ code: 1, msg: '请先登录后再查看日志' });
    const body = req.body || {};
    const requested = String(body.user || '').trim();
    if (requested && requested !== user) return res.json({ code: 1, msg: '只能查看自己的事件' });
    const result = eventLog.read({ user, event: body.event, ok: body.ok, since: body.since, until: body.until, limit: body.limit });
    res.json({ code: 0, user, ...result });
  });
  app.post('/api/user/events/summary', (req, res) => {
    const user = checkToken(req);
    if (!user) return res.json({ code: 1, msg: '请先登录后再查看摘要' });
    const events = eventLog.read({ user, limit: 5000 }).list;
    const since = Date.now() - 24 * 3600 * 1000;
    const recentFails = events.filter(item => item.event === 'login' && item.ok === false && item.ts >= since);
    const devices = [...new Set(events.filter(item => item.event === 'login' && item.ok).map(item => `${item.ip || ''}|${item.ua || ''}`))];
    res.json({ code: 0, user, suspicious: recentFails.length >= 5, fails24h: recentFails.length, devices: devices.length, lastFailIp: recentFails.at(-1)?.ip || '' });
  });
  app.post('/api/user/account', (req, res) => {
    const user = checkToken(req);
    if (!user || !accounts[user]) return res.json({ code: 1, msg: '请先登录后再查看账户信息' });
    const result = eventLog.read({ user, limit: 5000 });
    const events = result.list;
    const stats = {
      logins: events.filter(item => item.event === 'login' && item.ok).length + events.filter(item => item.event === 'register' && item.ok).length,
      fails: events.filter(item => (item.event === 'login' || item.event === 'register') && item.ok === false).length,
      posts: events.filter(item => item.event === 'post' && item.ok !== false).length,
      comments: events.filter(item => item.event === 'comment' && item.ok !== false).length,
      lastActive: events.reduce((max, item) => Math.max(max, Number(item.ts) || 0), 0),
    };
    res.json({ code: 0, account: {
      user, created: accounts[user].created || 0, lastLogin: accounts[user].lastLogin || 0,
      profile: accounts[user].profile || {}, hasPassword: Boolean(accounts[user].hash), deletedAt: accounts[user].deletedAt || 0, loginCount: accounts[user].loginCount || 0,
      sessions: Object.values(sessions).filter(item => item?.user === user && item.expires >= Date.now()).length,
    }, stats });
  });
  app.post('/api/user/rank/list', (req, res) => {
    const me = checkToken(req);
    if (!me) return res.json({ code: 1, msg: '请先登录查看收益榜' });
    const now = Date.now();
    const list = [];
    for (const [name, account] of Object.entries(accounts)) {
      let state;
      try { state = loadTrade(name); } catch { continue; }
      if (!state || account.deletedAt) continue;
      const { total, day, week, all } = tradePerformance(state, now, { dayMode: 'settled' });
      list.push({ nickname: account.profile?.nickname || name.slice(0, 1) + '***',
        avatar: account.profile?.avatar || '', me: name === me, total, day, week, all,
        ...(name === me ? { positions: state.positions || {} } : {}) });
    }
    res.json({ code: 0, list });
  });

  app.post('/api/user/remove', (req, res) => {
    const user = checkToken(req);
    if (!user || !accounts[user]) return res.json({ code: 1, msg: '未登录或会话已过期' });
    const acc = accounts[user];
    if (acc.deletedAt) return res.json({ code: 1, msg: '该账号已注销' });
    const hash = req.body && req.body.hash;
    if (!hash || sha(acc.salt + hash) !== acc.hash) {
      eventLog.append({ event: 'remove', user, ok: false, reason: 'bad-password' });
      return res.json({ code: 1, msg: '密码错误，无法注销' });
    }
    acc.deletedAt = Date.now();
    saveAccounts();
    for (const token of Object.keys(sessions)) if (sessions[token]?.user === user) delete sessions[token];
    saveSessions();
    eventLog.append({ event: 'remove', user, ok: true });
    res.json({ code: 0, deletedAt: acc.deletedAt });
  });
  app.post('/api/user/account/restore', (req, res) => {
    const actor = checkToken(req);
    const remote = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    const admin = String(process.env.PANPANLE_ADMIN_USER || '').trim();
    if (!actor || !admin || actor !== admin || !['127.0.0.1', '::1'].includes(remote)) {
      return res.json({ code: 1, msg: '无权执行账号恢复' });
    }
    const target = String(req.body?.user || '').trim();
    const account = accounts[target];
    if (!target || !account) return res.json({ code: 1, msg: '账号不存在' });
    if (!account.deletedAt) return res.json({ code: 1, msg: '账号未注销，无需恢复' });
    account.deletedAt = 0;
    account.restoredAt = Date.now();
    account.sessionVersion = (account.sessionVersion || 0) + 1;
    saveAccounts();
    for (const token of Object.keys(sessions)) if (sessions[token]?.user === target) delete sessions[token];
    saveSessions();
    eventLog.append({ event: 'restore', user: target, ok: true, actor, ...requestMeta(req) });
    res.json({ code: 0, restoredAt: account.restoredAt });
  });

  app.post('/api/user/password', async (req, res) => {
    const u = checkToken(req);
    if (!u) return res.json({ code: 1, msg: '未登录或会话已过期' });
    const { oldHash, newHash } = req.body || {};
    const acc = accounts[u];
    if (!acc) return res.json({ code: 1, msg: '账户数据异常' });
    if (pwdErr(newHash)) { eventLog.append({ event: 'password', user: u, ok: false, reason: 'invalid-password' }); return res.json({ code: 1, msg: '新密码至少 6 位' }); }
    if (!oldHash || sha(acc.salt + oldHash) !== acc.hash) { eventLog.append({ event: 'password', user: u, ok: false, reason: 'bad-password' }); return res.json({ code: 1, msg: '原密码错误' }); }
    const salt = crypto.randomBytes(16).toString('hex');
    acc.salt = salt; acc.hash = sha(salt + newHash);
    acc.sessionVersion = (acc.sessionVersion || 0) + 1;
    const currentToken = req.body.token;
    for (const token of Object.keys(sessions)) {
      if (sessions[token]?.user !== u) continue;
      if (token === currentToken) sessions[token].version = acc.sessionVersion;
      else delete sessions[token];
    }
    saveAccounts();
    saveSessions();
    eventLog.append({ event: 'password', user: u, ok: true, ...requestMeta(req) });
    res.json({ code: 0 });
  });
  cleanSessions();
  return cleanSessions;
};
