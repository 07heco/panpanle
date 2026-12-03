// 历史查询页：引入「牛股起爆探测器」本机历史服务（20 年全A日线 SQLite，127.0.0.1:8765）。
// 经盘盘乐服务端同源代理 /api/hist/*（无跨域），历史服务未启动时提示启动命令。
// 三大块：① 按交易日全A排名（可筛选/排序）② 个股区间走势 ③ 涨停天数排名（可自定义 SQL）。
const HistPage = {
  dates: [], first: '', last: '',
  sk: 'amt', sd: 'desc',
  NUMCOL: { c: 1, chg: 1, tr: 1, amt: 1, mv: 1, qc: 1 },
  loaded: false,
  NAMES: null,

  $: id => document.getElementById(id),
  nf(v, d) { return (v == null || isNaN(v)) ? '-' : Number(v).toFixed(d == null ? 2 : d); },
  esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },
  secidOf(code) { const c = String(code || ''); return (/^(6|9)/.test(c) ? '1.' : '0.') + c; },

  init() {
    if (window.__histInited) return;
    window.__histInited = true;
    const $ = this.$;
    $('hh-run').addEventListener('click', () => this.runDay());
    $('hh-top').addEventListener('change', () => this.runDay());
    $('hh-ind').addEventListener('change', () => this.runDay());
    $('hh-date').addEventListener('change', () => this.runDay());
    $('hh-prev').addEventListener('click', () => this.step(-1));
    $('hh-next').addEventListener('click', () => this.step(1));
    $('hh-last').addEventListener('click', () => { $('hh-date').value = this.dates[this.dates.length - 1] || this.last; this.runDay(); });
    // 表头点击排序：同列再点=反向；换列=数值列默认降序、文本列默认升序
    $('hh-table').querySelector('thead').addEventListener('click', e => {
      const th = e.target.closest('th[data-k]');
      if (!th) return;
      const k = th.getAttribute('data-k');
      if (k === this.sk) this.sd = this.sd === 'desc' ? 'asc' : 'desc';
      else { this.sk = k; this.sd = this.NUMCOL[k] ? 'desc' : 'asc'; }
      this.markHead(); this.runDay();
    });
    // 双击行 → 个股分析打开该股
    $('hh-table').querySelector('tbody').addEventListener('dblclick', e => {
      const tr = e.target.closest('tr[data-code]');
      if (!tr) return;
      const code = tr.dataset.code, name = tr.dataset.name || '';
      if (typeof enterAnalysis === 'function' && typeof OfflinePage !== 'undefined') {
        enterAnalysis(OfflinePage.secidOf(code), name);
      }
    });
    $('hh-stock-go').addEventListener('click', () => this.searchAndLoad());
    const stockChart = $('hh-chart');
    new ResizeObserver(() => {
      if (this.stockRows) this.draw(this.stockRows);
    }).observe(stockChart);
    $('hh-stock-q').addEventListener('keydown', e => { if (e.key === 'Enter') this.searchAndLoad(); });
    $('hh-sql-run').addEventListener('click', () => this.runSql());
    $('hh-sql-toggle').addEventListener('click', () => {
      const t = $('hh-sql-text'), open = t.style.display !== 'none' && !t.classList.contains('hidden');
      t.classList.toggle('hidden', open);
      $('hh-sql-toggle').textContent = open ? '查看 SQL' : '收起 SQL';
    });
    ['hh-d1', 'hh-d2', 'hh-n'].forEach(id => $(id).addEventListener('change', () => this.genAndRun()));
  },

  markHead() {
    this.$('hh-table').querySelectorAll('th.hhs').forEach(th => {
      const on = th.getAttribute('data-k') === this.sk;
      th.classList.toggle('on', on);
      th.querySelector('.ar').textContent = on ? (this.sd === 'desc' ? '▼' : '▲') : '⇅';
    });
  },

  showOffline(msg) {
    const box = this.$('hh-status');
    box.classList.add('hh-off');
    this.$('hh-status-body').setAttribute('role', 'alert');
    const reason = String(msg || '').replace(/^历史服务未响应[（(](.*)[）)](?:：.*)?$/, '$1');
    this.$('hh-status-body').innerHTML =
      '<b>历史服务未响应</b>' + (reason ? '（' + this.esc(reason) + '）' : '') + ' ' +
      '<button type="button" id="hh-retry" class="hh-btn">重试连接</button>';
    const r = this.$('hh-retry');
    if (r) r.addEventListener('click', () => { box.classList.remove('hh-off'); this.$('hh-status-body').textContent = '正在连接本机历史服务…'; this.load(true); });
  },

  // 首次进入页面时连接历史服务并拉取元数据
  load(force) {
    if (this.loaded && !force) return;
    this.init();
    fetch('/api/hist/meta', { cache: 'no-store' }).then(r => r.json()).then(m => {
      if (!m || !m.dates || m.error) { this.showOffline(m && m.error || '返回异常'); return; }
      this.dates = m.dates; this.first = m.first; this.last = m.last; this.loaded = true;
      this.$('hh-status').classList.remove('hh-off');
      this.$('hh-status-body').setAttribute('role', 'status');
      this.$('hh-status-body').innerHTML = '已连接本机历史服务｜<b>' + m.n_dates + '</b> 个交易日（' + m.first +
        ' → ' + m.last + '）｜<b>' + (m.n_stocks || '—') + '</b> 只股票｜' +
        (m.source === 'mysql' ? 'MySQL 日线，成交额和市值按亿元显示' : '含自算前复权价');
      this.$('hh-main').classList.remove('hidden');
      this.$('hh-stock').classList.remove('hidden');
      this.$('hh-sql').classList.remove('hidden');
      const d = this.$('hh-date'), to = this.$('hh-to'), from = this.$('hh-from'),
        d1 = this.$('hh-d1'), d2 = this.$('hh-d2');
      d.min = from.min = d1.min = m.first; d.max = to.max = d2.max = m.last;
      const value = new URLSearchParams(location.search).get('date') || '';
      const requested = value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      d.value = m.dates.includes(requested) ? requested : m.last;
      to.value = d2.value = m.last;
      from.value = m.dates[Math.max(0, m.dates.length - 250)];
      // 涨停统计默认近一年（全库窗口函数约 30 秒，近一年也要 10 秒+，首次先给小区间）
      d1.value = m.dates[Math.max(0, m.dates.length - 250)];
      fetch('/api/hist/inds').then(r => r.json()).then(res => {
        const sel = this.$('hh-ind');
        (res.inds || []).forEach(x => {
          const o = document.createElement('option');
          o.value = x; o.textContent = x;
          sel.appendChild(o);
        });
      }).catch(() => {});
      this.runDay();
      if (m.source !== 'mysql') this.genAndRun();
    }).catch(e => this.showOffline(e.message));
  },

  runDay() {
    const $ = this.$;
    const p = new URLSearchParams({
      date: $('hh-date').value || this.last,
      sort: this.sk, dir: this.sd, top: $('hh-top').value || '50'
    });
    if ($('hh-min-chg').value) p.set('min_chg', $('hh-min-chg').value);
    if ($('hh-min-amt').value) p.set('min_amt', $('hh-min-amt').value);
    if ($('hh-ind').value.trim()) p.set('ind', $('hh-ind').value.trim());
    if (location.pathname === '/history/' || new URLSearchParams(location.search).get('view') === 'hist') {
      const url = new URL(location.href);
      url.searchParams.set('date', p.get('date'));
      history.replaceState(history.state, '', url);
    }
    const request = this.dayRequest = (this.dayRequest || 0) + 1;
    const rows = $('hh-table').tBodies[0];
    rows.replaceChildren();
    $('hh-info').textContent = '查询中…';
    fetch('/api/hist/day?' + p.toString()).then(r => r.json()).then(res => {
      if (request !== this.dayRequest) return;
      if (res.error) { $('hh-info').textContent = res.error; return; }
      const nm = { code: '代码', name: '名称', ind: '行业', c: '收盘', chg: '涨跌%', tr: '换手%', amt: '成交额', mv: '市值', qc: '前复权' }[res.sort] || res.sort;
      $('hh-info').textContent = res.date + '｜命中 ' + res.total + ' 只，显示 ' + res.rows.length +
        '｜按' + nm + (res.dir === 'desc' ? '从高到低' : '从低到高');
      let h = '';
      res.rows.forEach((r, i) => {
        const cls = (r.chg == null) ? '' : (r.chg >= 0 ? 'up' : 'down');
        h += '<tr data-code="' + this.esc(r.code) + '" data-name="' + this.esc(r.name) + '"><td class="rk">' + (i + 1) + '</td>' +
          '<td class="hh-code">' + this.esc(r.code) + '</td><td><a href="/terminal/?secid=' +
          encodeURIComponent(OfflinePage.secidOf(r.code)) + '">' + this.esc(r.name) + '</a></td><td class="dim">' + this.esc(r.ind) + '</td>' +
          '<td>' + this.nf(r.c) + '</td><td class="' + cls + '">' + (r.chg == null ? '-' : (r.chg > 0 ? '+' : '') + this.nf(r.chg) + '%') + '</td>' +
          '<td>' + this.nf(r.tr) + '</td><td>' + this.nf(r.amt, 1) + '</td>' +
          '<td>' + (r.mv == null ? '-' : Math.round(r.mv)) + '</td><td class="dim">' + this.nf(r.qc, 3) + '</td></tr>';
      });
      rows.innerHTML = h || '<tr><td colspan="10" class="dim">无匹配记录</td></tr>';
      this.markHead();
    }).catch(e => { if (request === this.dayRequest) $('hh-info').textContent = '请求失败：' + e.message; });
  },

  step(delta) {
    let i = this.dates.indexOf(this.$('hh-date').value);
    if (i < 0) i = this.dates.length - 1;
    i = Math.min(this.dates.length - 1, Math.max(0, i + delta));
    this.$('hh-date').value = this.dates[i];
    this.runDay();
  },

  // ===== 个股区间走势 =====
  searchAndLoad() {
    const $ = this.$;
    const v = $('hh-stock-q').value.trim();
    if (!v) return;
    const request = this.stockRequest = (this.stockRequest || 0) + 1;
    const range = { from: $('hh-from').value, to: $('hh-to').value };
    const chart = $('hh-chart');
    this.stockRows = null;
    chart.getContext('2d').clearRect(0, 0, chart.width, chart.height);
    $('hh-stock-info').textContent = '加载中…';
    if (/^\d{6}$/.test(v)) { this.loadStock(v, range, request); return; }
    fetch('/api/hist/search?q=' + encodeURIComponent(v)).then(r => r.json()).then(res => {
      if (request !== this.stockRequest) return;
      if (res.error) { $('hh-stock-info').textContent = res.error; return; }
      if (!res.hits?.length) { $('hh-stock-info').textContent = '未找到该股票'; return; }
      this.loadStock(res.hits[0].code, range, request);
    }).catch(e => { if (request === this.stockRequest) $('hh-stock-info').textContent = '请求失败：' + e.message; });
  },

  loadStock(code, { from, to }, request) {
    const $ = this.$;
    const p = new URLSearchParams({ code });
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    fetch('/api/hist/stock?' + p.toString()).then(r => r.json()).then(res => {
      if (request !== this.stockRequest) return;
      if (res.error) { $('hh-stock-info').textContent = res.error; return; }
      if (!res.rows?.length) { $('hh-stock-info').textContent = '该区间无数据（未上市或停牌）'; return; }
      // 区间收益：qc 可能有 null（最新一日实时价未对齐）——取首个/最后一个有效 qc，全无则退回不复权收盘
      const qcs = res.rows.map(r => (r.qc != null && r.qc > 0) ? r.qc : null);
      const firstQ = qcs.find(v => v != null);
      const lastQ = [...qcs].reverse().find(v => v != null);
      const first = firstQ != null ? firstQ : res.rows[0].c;
      const last = lastQ != null ? lastQ : res.rows[res.rows.length - 1].c;
      const basis = res.adjustment === 'raw' ? '（不复权）' :
        res.adjustment === 'unknown' ? '（复权口径未知）' : firstQ != null ? '（前复权）' : '';
      $('hh-stock-info').innerHTML = '<b>' + this.esc(res.name) + '</b>（' + res.code + '）｜' + res.rows.length +
        ' 个交易日｜区间收益 <b class="' + (last >= first ? 'up' : 'down') + '">' +
        (first > 0 ? ((last / first - 1) * 100).toFixed(1) + '%' : '—') + '</b>' + basis;
      this.stockRows = res.rows;
      this.draw(this.stockRows);
    }).catch(e => { if (request === this.stockRequest) $('hh-stock-info').textContent = '请求失败：' + e.message; });
  },

  draw(rows) {
    const cv = this.$('hh-chart'), ctx = cv.getContext('2d');
    const W = cv.clientWidth, H = cv.clientHeight, padL = 8, padR = 58, padT = 10, padB = 18;
    if (W <= padL + padR || H < 100) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(W * ratio), height = Math.round(H * ratio);
    if (cv.width !== width || cv.height !== height) {
      cv.width = width;
      cv.height = height;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const adjusted = !rows.some(row => !Number.isFinite(Number(row.qc)) || !(Number(row.qc) > 0));
    const px = rows.map(row => adjusted ? Number(row.qc) : Number(row.c));
    const vol = rows.map(r => r.v || 0);
    let mn = Math.min.apply(null, px), mx = Math.max.apply(null, px);
    if (mn === mx) { mn -= 1; mx += 1; }
    const vmax = Math.max.apply(null, vol) || 1;
    const chartH = H - padT - padB - 46;
    const X = i => padL + (W - padL - padR) * i / Math.max(1, rows.length - 1);
    const Y = p => padT + chartH * (1 - (p - mn) / (mx - mn));
    ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.fillStyle = '#8a919b'; ctx.font = '11px sans-serif'; ctx.textAlign = 'left';
    for (let g = 0; g <= 4; g++) {
      const yy = padT + chartH * g / 4;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
      ctx.fillText((mx - (mx - mn) * g / 4).toFixed(2), W - padR + 6, yy + 4);
    }
    ctx.beginPath(); ctx.strokeStyle = '#f0b90b'; ctx.lineWidth = 1.4;
    px.forEach((p, i) => { i ? ctx.lineTo(X(i), Y(p)) : ctx.moveTo(X(i), Y(p)); });
    ctx.stroke();
    ctx.fillStyle = 'rgba(240,185,11,.20)';
    const bw = Math.max(1, (W - padL - padR) / rows.length * 0.7), vb = H - padB;
    vol.forEach((v, i) => { const hh = 40 * v / vmax; ctx.fillRect(X(i) - bw / 2, vb - hh, bw, hh); });
    ctx.fillStyle = '#8a919b'; ctx.textAlign = 'left'; ctx.fillText(rows[0].d, padL, H - 4);
    ctx.textAlign = 'right'; ctx.fillText(rows[rows.length - 1].d, W - padR, H - 4);
  },

  // ===== 涨停天数排名（SQL 预设 + 自定义）=====
  BK_CASE: "CASE WHEN b.code LIKE '00%' OR b.code LIKE '60%' THEN '主板' WHEN b.code LIKE '30%' OR b.code LIKE '68%' THEN '创业板&科创板' WHEN b.code LIKE '92%' THEN '北交所' END",
  BK_COND: "((b.code LIKE '00%' OR b.code LIKE '60%') AND b.qc/b.pc-1>=0.095 OR (b.code LIKE '30%' OR b.code LIKE '68%') AND b.qc/b.pc-1>=0.196 OR b.code LIKE '92%' AND b.qc/b.pc-1>=0.297)",
  rankingQuery: null,
  sqlRequest: 0,

  genAndRun() {
    const $ = this.$;
    const d1 = $('hh-d1').value, d2 = $('hh-d2').value;
    let n = parseInt($('hh-n').value, 10); if (!(n > 0)) n = 10;
    const where = [
      d1 && `date >= '${d1}'`,
      d2 && `date <= '${d2}'`
    ].filter(Boolean).join(' AND ') || '1=1';
    // 保留前复权价缺失的行，避免 LAG 跨记录比较。
    const sql = `WITH period AS (
      SELECT code, date, qc, LAG(date) OVER price_order AS previous_date,
             LAG(qc) OVER price_order AS previous_qc
      FROM bars WHERE ${where}
      WINDOW price_order AS (PARTITION BY code ORDER BY date)
    ), price_pairs AS (
      SELECT code, qc, CASE WHEN previous_date IS NULL THEN (
        SELECT earlier.qc FROM bars earlier
        WHERE earlier.code = period.code AND earlier.date < period.date
        ORDER BY earlier.date DESC LIMIT 1
      ) ELSE previous_qc END AS pc
      FROM period
    ), hits AS (
      SELECT ${this.BK_CASE} AS bk, b.code, COUNT(*) AS cnt
      FROM price_pairs b JOIN static s ON s.code = b.code
      WHERE b.qc > 0 AND b.pc > 0 AND ${this.BK_COND}
      GROUP BY bk, b.code
    )
    SELECT * FROM (
      SELECT ROW_NUMBER() OVER (PARTITION BY bk ORDER BY cnt DESC) AS 排名,
             bk AS 板块, t.code AS 代码, s.name AS 名称, s.ind AS 行业, t.cnt AS 涨停天数
      FROM hits t JOIN static s ON s.code = t.code
    ) WHERE 排名 <= ${n}
    ORDER BY CASE 板块 WHEN '主板' THEN 1 WHEN '创业板&科创板' THEN 2 ELSE 3 END, 排名`;
    this.rankingQuery = { sql, where, d1, d2 };
    $('hh-sql-text').value = sql;
    $('hh-sql-title').textContent = (d1 || this.first) + ' → ' + (d2 || this.last) + '，前 ' + n + ' 名';
    this.runSql();
  },

  async updateRankingCoverage(ranking, request) {
    const status = this.$('hh-sql-coverage');
    const source = '统计来源为旧 SQLite 历史库。';
    status.textContent = ranking ? source + ' 正在核对前复权数据覆盖范围…' : '自定义 SQL 查询旧 SQLite 历史库。';
    if (!ranking) return;
    const sql = `SELECT COUNT(*), COUNT(CASE WHEN priced > 0 THEN 1 END),
        COUNT(CASE WHEN priced < total THEN 1 END),
        MAX(CASE WHEN priced > 0 THEN date END),
        (SELECT date FROM bars ORDER BY date LIMIT 1),
        (SELECT date FROM bars ORDER BY date DESC LIMIT 1)
      FROM (
        SELECT date, COUNT(*) AS total, COUNT(CASE WHEN qc > 0 THEN 1 END) AS priced
        FROM bars WHERE ${ranking.where} GROUP BY date
      )`;
    try {
      const result = await this.querySql(sql);
      if (request !== this.sqlRequest) return;
      if (result.error) throw new Error(result.error);
      const [days, covered, incomplete, last, firstStored, lastStored] = result.rows[0];
      let note = covered
        ? `所选区间内，旧库 ${days} 个交易日中有 ${covered} 天包含可用前复权价，最后一天为 ${last}。`
        : '所选区间内，旧库没有可用于统计的前复权价。';
      if (incomplete) note += ` 其中 ${incomplete} 个交易日的前复权价存在缺失，排名仅统计可比记录。`;
      if ((ranking.d1 && firstStored && ranking.d1 < firstStored) ||
          (ranking.d2 && lastStored && ranking.d2 > lastStored)) {
        note += ` 所选区间超出旧库日线日期范围（${firstStored} 至 ${lastStored}）。`;
      }
      status.textContent = source + ' ' + note;
    } catch {
      if (request === this.sqlRequest) status.textContent = source + ' 暂时无法核对前复权数据覆盖范围。';
    }
  },

  querySql(sql) {
    return fetch('/api/hist/sql?q=' + encodeURIComponent(sql)).then(response => response.json());
  },

  _sqlCache: Object.create(null),   // SQL 文本 → { info, html }
  runSql() {
    const key = this.$('hh-sql-text').value;
    if (!key.trim()) return this.genAndRun();
    const request = ++this.sqlRequest;
    this.updateRankingCoverage(key === this.rankingQuery?.sql ? this.rankingQuery : null, request);
    const cached = this._sqlCache[key];
    if (cached) {
      this.$('hh-sql-info').textContent = cached.info + '（缓存）';
      this.$('hh-sql-out').innerHTML = cached.html;
      return;
    }
    this.$('hh-sql-info').textContent = '执行中…（全库统计较慢，约 10–30 秒）';
    this.querySql(key).then(res => {
      if (request !== this.sqlRequest) return;
      if (res.error) { this.$('hh-sql-info').textContent = res.error; this.$('hh-sql-out').innerHTML = ''; return; }
      const info = res.rows.length + ' 行 · ' + ((res.ms || 0) / 1000).toFixed(1) + ' 秒';
      this.$('hh-sql-info').textContent = info;
      this.withNames(() => {
        if (request !== this.sqlRequest) return;
        this.renderSql(res);
        this._sqlCache[key] = { info, html: this.$('hh-sql-out').innerHTML };
      });
    }).catch(e => {
      if (request !== this.sqlRequest) return;
      this.$('hh-sql-info').textContent = '请求失败：' + e.message;
      this.$('hh-sql-out').innerHTML = '';
    });
  },

  withNames(fn) {
    if (this.NAMES) return fn(this.NAMES);
    fetch('/api/hist/names').then(r => r.json()).then(m => { this.NAMES = m || {}; fn(this.NAMES); })
      .catch(() => { this.NAMES = {}; fn(this.NAMES); });
  },

  sqlTableHtml(cols, rows) {
    let h = '<table class="hh-tbl"><thead><tr>' + cols.map(c => '<th>' + this.esc(c) + '</th>').join('') + '</tr></thead><tbody>';
    rows.forEach(r => { h += '<tr>' + r.map(v => '<td>' + this.esc(v == null ? '-' : v) + '</td>').join('') + '</tr>'; });
    return h + '</tbody></table>';
  },

  renderSql(res) {
    let cols = res.cols, rows = res.rows;
    const low = cols.map(c => String(c).toLowerCase());
    let ci = low.indexOf('code');
    if (ci < 0) ci = cols.indexOf('代码');
    if (ci >= 0 && low.indexOf('name') < 0 && cols.indexOf('名称') < 0 && this.NAMES) {
      cols = cols.slice();
      cols.splice(ci + 1, 0, '名称');
      rows = rows.map(r => { const r2 = r.slice(); r2.splice(ci + 1, 0, this.NAMES[String(r[ci])] || ''); return r2; });
    }
    const bi = cols.indexOf('板块');
    if (bi < 0) { this.$('hh-sql-out').innerHTML = this.sqlTableHtml(cols, rows); return; }
    const order = ['主板', '创业板&科创板', '北交所'];
    const label = { '主板': '主板（00/60 开头，涨停 ≥ 9.5%）', '创业板&科创板': '创业板 & 科创板（30/68 开头，涨停 ≥ 19.6%）', '北交所': '北交所（92 开头，涨停 ≥ 29.7%）' };
    const cols2 = cols.slice(); cols2.splice(bi, 1);
    const drop = r => { const r2 = r.slice(); r2.splice(bi, 1); return r2; };
    let h = '';
    order.forEach(bk => {
      const gr = rows.filter(r => r[bi] === bk);
      if (gr.length) h += '<div class="hh-bk">' + this.esc(label[bk]) + '</div>' + this.sqlTableHtml(cols2, gr.map(drop));
    });
    const seen = {}; order.forEach(bk => { seen[bk] = 1; });
    const extra = {};
    rows.forEach(r => { const v = r[bi]; if (v != null && !seen[v]) extra[v] = 1; });
    Object.keys(extra).forEach(bk => {
      h += '<div class="hh-bk">' + this.esc(bk) + '</div>' + this.sqlTableHtml(cols2, rows.filter(r => r[bi] === bk).map(drop));
    });
    this.$('hh-sql-out').innerHTML = h || '<div class="hh-tip">无匹配记录</div>';
  },

  // 导航进入页面时调用
  render() { this.load(); }
};
