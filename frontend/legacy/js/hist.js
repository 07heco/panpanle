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
  esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); },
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
    this.$('hh-status-body').innerHTML =
      '<b>历史服务未响应</b>（' + this.esc(msg) + '）<br>' +
      '在「模型1」项目目录执行 <span class="hh-code">python .build/serve_hist.py</span> 启动本机历史服务后，点下方按钮重试：' +
      '<button type="button" id="hh-retry" class="hh-btn" style="margin-left:8px;">重试连接</button>';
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
      this.$('hh-status-body').innerHTML = '已连接本机历史服务｜<b>' + m.n_dates + '</b> 个交易日（' + m.first +
        ' → ' + m.last + '）｜<b>' + (m.n_stocks || '—') + '</b> 只股票｜' +
        (m.source === 'mysql' ? 'MySQL 日线，成交额和市值按亿元显示' : '含自算前复权价');
      this.$('hh-main').classList.remove('hidden');
      this.$('hh-stock').classList.remove('hidden');
      this.$('hh-sql').classList.remove('hidden');
      const d = this.$('hh-date'), to = this.$('hh-to'), from = this.$('hh-from'),
        d1 = this.$('hh-d1'), d2 = this.$('hh-d2');
      d.min = from.min = d1.min = m.first; d.max = to.max = d2.max = m.last;
      d.value = to.value = d2.value = m.last;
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
    $('hh-info').textContent = '查询中…';
    fetch('/api/hist/day?' + p.toString()).then(r => r.json()).then(res => {
      if (res.error) { $('hh-info').textContent = res.error; return; }
      const nm = { code: '代码', name: '名称', ind: '行业', c: '收盘', chg: '涨跌%', tr: '换手%', amt: '成交额', mv: '市值', qc: '前复权' }[res.sort] || res.sort;
      $('hh-info').textContent = res.date + '｜命中 ' + res.total + ' 只，显示 ' + res.rows.length +
        '｜按' + nm + (res.dir === 'desc' ? '从高到低' : '从低到高');
      let h = '';
      res.rows.forEach((r, i) => {
        const cls = (r.chg == null) ? '' : (r.chg >= 0 ? 'up' : 'down');
        h += '<tr data-code="' + this.esc(r.code) + '" data-name="' + this.esc(r.name) + '"><td class="rk">' + (i + 1) + '</td>' +
          '<td class="hh-code">' + r.code + '</td><td>' + this.esc(r.name) + '</td><td class="dim">' + this.esc(r.ind) + '</td>' +
          '<td>' + this.nf(r.c) + '</td><td class="' + cls + '">' + (r.chg == null ? '-' : (r.chg > 0 ? '+' : '') + this.nf(r.chg) + '%') + '</td>' +
          '<td>' + this.nf(r.tr) + '</td><td>' + this.nf(r.amt, 1) + '</td>' +
          '<td>' + (r.mv == null ? '-' : Math.round(r.mv)) + '</td><td class="dim">' + this.nf(r.qc, 3) + '</td></tr>';
      });
      $('hh-table').querySelector('tbody').innerHTML = h || '<tr><td colspan="10" class="dim">无匹配记录</td></tr>';
      this.markHead();
    }).catch(e => { $('hh-info').textContent = '请求失败：' + e.message; });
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
    const v = this.$('hh-stock-q').value.trim();
    if (!v) return;
    if (/^\d{6}$/.test(v)) { this.loadStock(v); return; }
    fetch('/api/hist/search?q=' + encodeURIComponent(v)).then(r => r.json()).then(res => {
      if (!res.hits || !res.hits.length) { this.$('hh-stock-info').textContent = '未找到该股票'; return; }
      this.loadStock(res.hits[0].code);
    }).catch(e => { this.$('hh-stock-info').textContent = '请求失败：' + e.message; });
  },

  loadStock(code) {
    const $ = this.$;
    const p = new URLSearchParams({ code });
    if ($('hh-from').value) p.set('from', $('hh-from').value);
    if ($('hh-to').value) p.set('to', $('hh-to').value);
    $('hh-stock-info').textContent = '加载中…';
    fetch('/api/hist/stock?' + p.toString()).then(r => r.json()).then(res => {
      if (res.error) { $('hh-stock-info').textContent = res.error; return; }
      if (!res.n) { $('hh-stock-info').textContent = '该区间无数据（未上市或停牌）'; return; }
      // 区间收益：qc 可能有 null（最新一日实时价未对齐）——取首个/最后一个有效 qc，全无则退回不复权收盘
      const qcs = res.rows.map(r => (r.qc != null && r.qc > 0) ? r.qc : null);
      const firstQ = qcs.find(v => v != null);
      const lastQ = [...qcs].reverse().find(v => v != null);
      const first = firstQ != null ? firstQ : res.rows[0].c;
      const last = lastQ != null ? lastQ : res.rows[res.rows.length - 1].c;
      const basis = res.adjustment === 'raw' ? '（不复权）' :
        res.adjustment === 'unknown' ? '（复权口径未知）' : firstQ != null ? '（前复权）' : '';
      $('hh-stock-info').innerHTML = '<b>' + this.esc(res.name) + '</b>（' + res.code + '）｜' + res.n +
        ' 个交易日｜区间收益 <b class="' + (last >= first ? 'up' : 'down') + '">' +
        (first > 0 ? ((last / first - 1) * 100).toFixed(1) + '%' : '—') + '</b>' + basis;
      this.draw(res.rows);
    }).catch(e => { $('hh-stock-info').textContent = '请求失败：' + e.message; });
  },

  draw(rows) {
    const cv = this.$('hh-chart'), ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height, padL = 8, padR = 58, padT = 10, padB = 18;
    ctx.clearRect(0, 0, W, H);
    const px = rows.map(r => r.qc || r.c);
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
  genAndRun() {
    const $ = this.$;
    const d1 = $('hh-d1').value, d2 = $('hh-d2').value;
    let n = parseInt($('hh-n').value, 10); if (!(n > 0)) n = 10;
    let inner = 'SELECT code, date, qc, LAG(qc) OVER (PARTITION BY code ORDER BY date) pc FROM bars WHERE qc IS NOT NULL';
    if (d1) inner += " AND date>='" + d1 + "'";
    if (d2) inner += " AND date<='" + d2 + "'";
    $('hh-sql-text').value =
      'SELECT * FROM (SELECT ROW_NUMBER() OVER (PARTITION BY bk ORDER BY cnt DESC) AS 排名, bk AS 板块, t.code AS 代码, s.name AS 名称, s.ind AS 行业, t.cnt AS 涨停天数 ' +
      'FROM (SELECT ' + this.BK_CASE + ' AS bk, b.code AS code, COUNT(*) AS cnt FROM (' + inner +
      ') b JOIN static s ON s.code=b.code WHERE b.pc IS NOT NULL AND ' + this.BK_COND + ' GROUP BY bk, b.code) t ' +
      'JOIN static s ON s.code=t.code) WHERE 排名<=' + n +
      " ORDER BY CASE 板块 WHEN '主板' THEN 1 WHEN '创业板&科创板' THEN 2 ELSE 3 END, 排名";
    $('hh-sql-title').textContent = (d1 || this.first) + ' → ' + (d2 || this.last) + '，前 ' + n + ' 名';
    this.runSql();
  },

  _sqlCache: {},   // SQL 文本 → { info, html }：同参数查询不重复跑（服务端也有 10 分钟缓存）
  runSql() {
    const key = this.$('hh-sql-text').value;
    const cached = this._sqlCache[key];
    if (cached) {
      this.$('hh-sql-info').textContent = cached.info + '（缓存）';
      this.$('hh-sql-out').innerHTML = cached.html;
      return;
    }
    this.$('hh-sql-info').textContent = '执行中…（全库统计较慢，约 10–30 秒）';
    fetch('/api/hist/sql?q=' + encodeURIComponent(key)).then(r => r.json()).then(res => {
      if (res.error) { this.$('hh-sql-info').textContent = res.error; this.$('hh-sql-out').innerHTML = ''; return; }
      const info = res.rows.length + ' 行 · ' + ((res.ms || 0) / 1000).toFixed(1) + ' 秒';
      this.$('hh-sql-info').textContent = info;
      this.withNames(() => {
        this.renderSql(res);
        this._sqlCache[key] = { info, html: this.$('hh-sql-out').innerHTML };
      });
    }).catch(e => { this.$('hh-sql-info').textContent = '请求失败：' + e.message; });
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
