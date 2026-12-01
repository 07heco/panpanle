module.exports = function mountHistory(app, fetchOnce) {
  // ===== 历史查询代理（牛股起爆探测器本机历史服务 127.0.0.1:8765，20 年全A日线 SQLite）=====
  // 走代理而非前端直连：同源无跨域限制，且前端无需关心历史服务是否启动。
  const HIST_BASE = (process.env.PANPANLE_HISTORY_URL || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  const HIST_UA = { 'User-Agent': 'Mozilla/5.0 (panpanle proxy)' };
  // /api/sql 全库窗口函数统计较慢（全库约 30 秒），结果缓存 10 分钟：重复进入页面/同参数查询秒回
  const HIST_SQL_CACHE = new Map();   // q -> { ts, body }
  const HIST_SQL_TTL = 10 * 60 * 1000;
  async function histProxy(url, res) {
    try {
      if (url.includes('/api/sql')) {
        const hit = HIST_SQL_CACHE.get(url);
        if (hit && Date.now() - hit.ts < HIST_SQL_TTL) { res.json(hit.body); return; }
        const body = await fetchOnce(url, 120000, HIST_UA);
        if (!body.error) {
          if (HIST_SQL_CACHE.size > 30) HIST_SQL_CACHE.clear();
          HIST_SQL_CACHE.set(url, { ts: Date.now(), body });
        }
        res.json(body);
        return;
      }
      const body = await fetchOnce(url, 15000, HIST_UA);
      res.json(body);
    } catch (e) {
      res.json({ error: '历史服务未响应（' + e.message + '）：请在「模型1」目录执行 python .build/serve_hist.py 后重试' });
    }
  }
  app.get('/api/hist/sql', (req, res) => histProxy(HIST_BASE + '/api/sql?q=' + encodeURIComponent(req.query.q || ''), res));
  if (process.env.PANPANLE_MYSQL_HISTORY_URL) {
    return require('./history-mysql')(app, process.env.PANPANLE_MYSQL_HISTORY_URL);
  }

  app.get('/api/hist/meta', (req, res) => histProxy(HIST_BASE + '/api/meta', res));
  app.get('/api/hist/inds', (req, res) => histProxy(HIST_BASE + '/api/inds', res));
  app.get('/api/hist/names', (req, res) => histProxy(HIST_BASE + '/api/names', res));
  app.get('/api/hist/search', (req, res) => histProxy(HIST_BASE + '/api/search?q=' + encodeURIComponent(req.query.q || ''), res));
  app.get('/api/hist/day', (req, res) => {
    const q = req.query || {};
    const p = new URLSearchParams({ date: q.date || '', sort: q.sort || 'amt', dir: q.dir || 'desc', top: q.top || '50' });
    if (q.min_chg) p.set('min_chg', q.min_chg);
    if (q.min_amt) p.set('min_amt', q.min_amt);
    if (q.ind) p.set('ind', q.ind);
    histProxy(HIST_BASE + '/api/day?' + p.toString(), res);
  });
  app.get('/api/hist/stock', (req, res) => {
    const q = req.query || {};
    const p = new URLSearchParams({ code: q.code || '' });
    if (q.from) p.set('from', q.from);
    if (q.to) p.set('to', q.to);
    histProxy(HIST_BASE + '/api/stock?' + p.toString(), res);
  });
};
