const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const stockId = /^\d{1,2}\.\d{6}$/;
const isIndex = secid => /^(?:1\.000|0\.(?:399|899))\d{3}$/.test(secid);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temp, file);
}

function mountRecent(app, dataDir, checkToken) {
  const dir = path.join(dataDir, 'recent');
  const fileOf = user => path.join(dir, crypto.createHash('sha256').update(user).digest('hex') + '.json');
  const load = user => {
    const value = readJson(fileOf(user), []);
    return Array.isArray(value) ? value.filter(item => item && stockId.test(item.s) && !isIndex(item.s)).slice(0, 100) : [];
  };
  const userOf = req => checkToken(req);
  const fail = res => res.json({ code: 1, msg: '会话已过期' });

  app.post('/api/recent/get', (req, res) => {
    const user = userOf(req);
    if (!user) return fail(res);
    try { return res.json({ code: 0, list: load(user) }); }
    catch { return res.json({ code: 1, msg: '最近浏览读取失败，请重试' }); }
  });

  app.post('/api/recent/add', (req, res) => {
    const user = userOf(req);
    if (!user) return fail(res);
    const secid = String(req.body?.secid || '');
    if (!stockId.test(secid) || isIndex(secid)) return res.json({ code: 0, list: load(user) });
    const name = String(req.body?.name || secid.split('.')[1]).slice(0, 100);
    try {
      const list = load(user).filter(item => item.s !== secid);
      list.unshift({ s: secid, n: name, at: Date.now() });
      const next = list.slice(0, 100);
      writeJson(fileOf(user), next);
      return res.json({ code: 0, list: next });
    } catch { return res.json({ code: 1, msg: '最近浏览保存失败，请重试' }); }
  });

  app.post('/api/recent/del', (req, res) => {
    const user = userOf(req);
    if (!user) return fail(res);
    const secid = String(req.body?.secid || '');
    try {
      const next = load(user).filter(item => item.s !== secid);
      writeJson(fileOf(user), next);
      return res.json({ code: 0, list: next });
    } catch { return res.json({ code: 1, msg: '最近浏览删除失败，请重试' }); }
  });
}

module.exports = { mountRecent };
