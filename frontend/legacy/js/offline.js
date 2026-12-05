// 数据中心：读取离线批处理（Hadoop 链路）的结果并展示
// 分层加载：daily_stats.json（全部交易日统计摘要，约 400KB）
//          + topn/<YYYY>.json（当年每日涨跌榜明细，约 200KB，选中该年时按需拉取）
const OfflinePage = {
  data: null,        // daily_stats.json
  curDate: new URLSearchParams(location.search).get('date')?.replace(/-/g, ''),
  years: {},         // '2026' -> { '20261112': {top:[], bottom:[]} }
  pending: {},
  loaded: false,
  err: null,
  busy: false,

  fmtNum(n) {
    if (n == null) return '--';
    return Number(n).toLocaleString('zh-CN');
  },
  fmtVol(v) {
    if (v == null) return '--';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿手';
    if (v >= 1e4) return (v / 1e4).toFixed(1) + '万手';
    return Math.round(v) + '手';
  },
  fmtTime(s) {
    if (!s) return '--';
    return String(s).replace('T', ' ').slice(0, 16);
  },
  fmtDate(d) {
    const s = String(d || '');
    return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : s;
  },
  secidOf(code) {
    const c = String(code || '');
    return (/^[69]/.test(c) && !c.startsWith('92') ? '1.' : '0.') + c;
  },

  async load(force) {
    if (this.loaded && !force) return;
    try {
      const r = await fetch('/data/offline/daily_stats.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      this.data = await r.json();
      this.err = null;
      const ds = (this.data && this.data.dates) || [];
      if (!this.curDate || !ds.some(x => x[0] === this.curDate)) {
        this.curDate = ds.length ? ds[0][0] : null;
      }
    } catch (e) {
      this.data = null;
      this.err = e.message || String(e);
      this.curDate = null;
    }
    this.loaded = true;
    if (force) { this.years = {}; this.pending = {}; }
  },

  // 按年拉取明细（同一年只请求一次）
  ensureYear(date) {
    const y = String(date).slice(0, 4);
    if (this.years[y]) return Promise.resolve(this.years[y]);
    if (this.pending[y]) return this.pending[y];
    const prefix = this.data?.batchId ? 'batches/' + encodeURIComponent(this.data.batchId) + '/' : '';
    const pending = this.pending;
    const years = this.years;
    pending[y] = fetch(`/data/offline/${prefix}topn/${y}.json?t=` + Date.now(), { cache: 'no-store' })
      .then(r => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(j => (years[y] = j.dates || {}))
      .catch(() => null)
      .finally(() => { delete pending[y]; });
    return pending[y];
  },

  // ===== 日期选择：年 / 月滚轮 + 月历格子点选日期（单一面板） =====
  openCalendar() {
    const cal = document.getElementById('dc-calendar');
    if (!cal || !this.data || !this.data.dates) return;
    const ds = this.data.dates;
    const cur = String(this.curDate || ds[0][0]);
    this.wheel = { y: +cur.slice(0, 4), m: +cur.slice(4, 6), d: +cur.slice(6, 8) };
    cal.classList.remove('hidden');
    this.renderCalendar();
  },

  // 生成某年某月的月历格子 HTML（彩色=有数据交易日，灰色=非交易日）
  _calCells(y, m) {
    const map = new Map((this.data.dates || []).map(x => [String(x[0]), x]));
    const pad2 = n => String(n).padStart(2, '0');
    // 当月 1 号星期几（周一=0 … 周日=6）
    const first = new Date(y, m - 1, 1).getDay();
    const lead = (first + 6) % 7;
    const days = new Date(y, m, 0).getDate();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span class="dc-cal-cell empty"></span>';
    for (let d = 1; d <= days; d++) {
      const key = `${y}${pad2(m)}${pad2(d)}`;
      const rec = map.get(key);
      const sel = key === String(this.curDate) ? ' sel' : '';
      if (rec) {
        const up = rec[2] || 0, down = rec[3] || 0;
        const tone = up > down ? 'upday' : down > up ? 'downday' : '';
        cells += `<button type="button" class="dc-cal-cell day has${sel} ${tone}" data-date="${key}" title="${key.slice(0,4)}-${key.slice(4,6)}-${key.slice(6)}　涨 ${up} / 跌 ${down}">${d}</button>`;
      } else {
        cells += `<span class="dc-cal-cell day off" title="非交易日">${d}</span>`;
      }
    }
    return cells;
  },

  // ===== 年 / 月两列滚轮 + 下方月历格子点选日期 =====
  renderCalendar() {
    const cal = document.getElementById('dc-calendar');
    if (!cal || !this.data || !this.wheel) return;
    const dates = this.data.dates || [];
    const yMax = +String(dates[0] || '20261231').slice(0, 4);
    const yMin = +String(dates[dates.length - 1] || '19900101').slice(0, 4);
    const years = []; for (let i = yMin; i <= yMax; i++) years.push(i);
    const months = []; for (let i = 1; i <= 12; i++) months.push(i);
    this.wheel.lists = { year: years, month: months };
    const pad = n => String(n).padStart(2, '0');
    // 年 / 月列首尾各补 K 个克隆项，形成首尾循环（滚动进入克隆区后瞬移回真实区，视觉无缝）
    // 年列表由数据动态生成（如 1990~2026）：2026 下滚 → 1990；数据更新到 2027 后自动变为 2026 → 2027 → 1990
    const WK = 3;
    const yearRing = [...years.slice(-WK), ...years, ...years.slice(0, WK)];
    const monthRing = [...months.slice(-WK), ...months, ...months.slice(0, WK)];
    const col = (key, list, fmt) =>
      `<div class="dcp-col" data-col="${key}"><div class="dcp-scroll"><div class="dcp-pad"></div>` +
      list.map(v => `<div class="dcp-item" data-v="${v}">${fmt(v)}</div>`).join('') +
      `<div class="dcp-pad"></div></div></div>`;
    cal.innerHTML =
      '<div class="dcp-head"><button type="button" class="dcp-cancel">取消</button>' +
      '<span class="dcp-title">选择交易日</span>' +
      '<button type="button" class="dcp-ok">确定</button></div>' +
      '<div class="dcp-body"><div class="dcp-highlight"></div>' +
      col('year', yearRing, v => v + ' 年') +
      col('month', monthRing, v => pad(v) + ' 月') +
      '</div>' +
      '<div class="dc-cal-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>' +
      `<div class="dc-cal-grid">${this._calCells(this.wheel.y, this.wheel.m)}</div>` +
      '<div class="dcp-foot">上下滚动选年月 · 年月首尾循环 · 点下方日期选定</div>';
    this._wheelPosition();
  },

  // 把滚轮列滚动到当前选中值（年 / 月列均含 WK 个克隆项，需偏移 WK）
  _wheelPosition() {
    const cal = document.getElementById('dc-calendar');
    if (!cal || !this.wheel || !this.wheel.lists) return;
    const H = 36, WK = 3, w = this.wheel;
    const picks = { year: w.lists.year.indexOf(w.y), month: w.lists.month.indexOf(w.m) };
    cal.querySelectorAll('.dcp-col').forEach(c => {
      const key = c.dataset.col;
      let idx = picks[key]; if (idx == null || idx < 0) idx = 0;
      const sc = c.querySelector('.dcp-scroll');
      if (sc) { sc.scrollTop = (WK + idx) * H; sc.__idx = WK + idx; }
      this._wheelHighlight(c, key === 'month' ? w.m : w.y);
    });
  },

  _wheelHighlight(colEl, val) {
    const v = +val;
    colEl.querySelectorAll('.dcp-item').forEach(it => it.classList.toggle('on', +it.dataset.v === v));
  },

  async render(force) {
    const rf = document.getElementById('dc-refresh');
    if (rf && !rf.__bound) {
      rf.__bound = true;
      rf.addEventListener('click', () => { this.loaded = false; this.render(true); });
    }
    const prevB = document.getElementById('dc-prev');
    const nextB = document.getElementById('dc-next');
    const dateBtn = document.getElementById('dc-date-btn');
    const cal = document.getElementById('dc-calendar');
    if (dateBtn && !dateBtn.__bound) {
      dateBtn.__bound = true;
      dateBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (cal.classList.contains('hidden')) this.openCalendar();
        else cal.classList.add('hidden');
      });
      // 点日历外关闭
      document.addEventListener('click', e => {
        if (!cal.classList.contains('hidden') && !cal.contains(e.target) && e.target !== dateBtn) {
          cal.classList.add('hidden');
        }
      });
      // 面板内交互（事件委托）
      cal.addEventListener('click', e => {
        if (e.target.closest('.dcp-cancel')) { cal.classList.add('hidden'); return; }
        if (e.target.closest('.dcp-ok')) {
          // 确定 → 应用月历格子中高亮选中的日期
          const sel = cal.querySelector('.dc-cal-cell.sel');
          cal.classList.add('hidden');
          if (sel) { this.curDate = sel.dataset.date; this.render(); }
          return;
        }
        // 月历格子：点交易日直接应用
        const pick = e.target.closest('[data-date]');
        if (pick) { this.curDate = pick.dataset.date; cal.classList.add('hidden'); this.render(); return; }
        // 滚轮：点某行 → 滚到中间选中
        const item = e.target.closest('.dcp-item');
        if (item) {
          const sc = item.closest('.dcp-scroll');
          const row = item.offsetTop - 72;   // 减去顶部 padding
          sc.__idx = Math.max(0, Math.round(row / 36));   // 同步逻辑索引，避免滚轮步进错位
          sc.scrollTo({ top: row, behavior: 'smooth' });
        }
      });
      // 鼠标滚轮一格 = 滚轮列精确移动一项（拦截原生滚动，避免一格跳多行）
      // 年 / 月列均首尾循环：12月下滚→1月、1月上滚→12月；2026下滚→1990、1990上滚→2026
      cal.addEventListener('wheel', e => {
        const sc = e.target.closest('.dcp-scroll');
        if (!sc || !this.wheel) return;
        e.preventDefault();
        const key = sc.closest('.dcp-col').dataset.col;
        const list = this.wheel.lists[key];
        if (!list || !list.length) return;
        const H = 36, WK = 3;
        const len = list.length;
        const cur = (sc.__idx != null) ? sc.__idx : Math.max(0, Math.round(sc.scrollTop / H));
        const dir = e.deltaY > 0 ? 1 : -1;
        let target;
        if (len > WK) {                                // 环形循环列：视觉索引含克隆偏移
          const real = ((cur - WK) % len + len) % len;
          const next = (real + dir + len) % len;
          target = (real === len - 1 && dir === 1) ? WK + len      // 滚入底部克隆（首项）
                 : (real === 0 && dir === -1) ? WK - 1            // 滚入顶部克隆（末项）
                 : WK + next;
        } else {                                       // 列表太短不循环，边界截停
          target = Math.max(0, Math.min(len - 1, cur + dir));
        }
        if (target === cur) return;
        sc.__idx = target;
        sc.scrollTo({ top: target * H, behavior: 'smooth' });
      }, { passive: false });
      // 滚动停止 → 更新选中值（日期随年月联动重建）；落在克隆区则瞬移回真实区
      let wheelTimer = null;
      cal.addEventListener('scroll', e => {
        const sc = e.target.closest('.dcp-scroll');
        if (!sc || !this.wheel) return;
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => {
          const colEl = sc.closest('.dcp-col');
          const key = colEl.dataset.col;
          const H = 36, WK = 3;
          const idx = Math.max(0, Math.round(sc.scrollTop / H));
          const list = this.wheel.lists[key];
          const len = list.length;
          let val;
          if (len > WK) {
            let real;
            if (idx < WK) real = len - WK + idx;             // 顶部克隆区（末项克隆）
            else if (idx >= WK + len) real = idx - WK - len; // 底部克隆区（首项克隆）
            else real = idx - WK;
            if (idx < WK || idx >= WK + len) {               // 克隆区 → 无动画瞬移回真实区（视觉无缝）
              sc.scrollTop = (WK + real) * H;
              sc.__idx = WK + real;
            } else {
              sc.__idx = idx;
            }
            val = list[real];
          } else {                                           // 列表太短：普通吸附
            const posIdx = Math.max(0, Math.min(len - 1, idx));
            sc.scrollTop = posIdx * H;
            sc.__idx = posIdx;
            val = list[posIdx];
          }
          this._wheelHighlight(colEl, val);
          if (key === 'year') this.wheel.y = val;
          else if (key === 'month') this.wheel.m = val;
          if (key === 'year' || key === 'month') {   // 年月变了 → 重建下方月历格子
            const grid = cal.querySelector('.dc-cal-grid');
            if (grid) grid.innerHTML = this._calCells(this.wheel.y, this.wheel.m);
          }
        }, 90);
      }, true);
    }
    if (prevB && !prevB.__bound) {
      prevB.__bound = true;
      prevB.addEventListener('click', () => this.shift(1));   // 列表降序：+1 = 更早
    }
    if (nextB && !nextB.__bound) {
      nextB.__bound = true;
      nextB.addEventListener('click', () => this.shift(-1));
    }

    await this.load(force);
    const meta = document.getElementById('dc-meta');
    const boxS = document.getElementById('dc-stats');
    const tbTop = document.getElementById('dc-top');
    const tbBot = document.getElementById('dc-bottom');
    const range = document.getElementById('dc-range');
    if (!meta || !boxS || !tbTop || !tbBot) return;

    if (!this.data || !this.data.dates || !this.data.dates.length) {
      meta.innerHTML = '<span class="dc-warn">未找到离线结果 public/data/offline/daily_stats.json，' +
        (this.err ? '（' + this.err + '）' : '') + '</span>';
      const cal = document.getElementById('dc-calendar');
      if (cal) cal.classList.add('hidden');
      const label = document.getElementById('dc-date-label');
      if (label) label.textContent = '--';
      if (range) range.textContent = '';
      boxS.innerHTML = '';
      tbTop.innerHTML = tbBot.innerHTML = '';
      document.getElementById('dc-foot').innerHTML =
        '在项目根目录执行：<code>cd hadoop</code> → <code>python export_hdfs.py</code> → ' +
        '<code>python run_local.py</code>，然后点右上角「刷新」。';
      return;
    }

    const d = this.data;
    const dates = d.dates;                       // [[date,n,up,down,flat,avg,vol], ...] 日期降序
    const idx = Math.max(0, dates.findIndex(x => x[0] === this.curDate));
    const cur = dates[idx];
    this.curDate = cur[0];
    const url = new URL(location.href);
    if (location.pathname === '/data-center/' || url.searchParams.get('view') === 'offline') {
      url.searchParams.set('date', String(this.curDate));
      history.replaceState(history.state, '', url);
    }
    const alternate = document.getElementById('dc-new-link');
    const onDataCenter = location.pathname === '/data-center/';
    if (alternate) {
      alternate.textContent = onDataCenter ? '旧版数据中心' : '打开数据中心';
      alternate.href = (onDataCenter ? '/?view=offline&date=' : '/data-center/?date=') + encodeURIComponent(this.curDate);
    }
    document.getElementById('dc-history-link').href = '/history/?date=' + encodeURIComponent(this.curDate);

    meta.innerHTML = `计算任务 <b>${d.job || 'DailyTopN'}</b>` +
      ` · 引擎 <b>${d.engine || '-'}</b>` +
      ` · 输入 <b>${this.fmtNum(d.inputRows)}</b> 行` +
      ` · 交易日 <b>${this.fmtNum(d.days)}</b> 个` +
      ` · 覆盖 <b>${this.fmtDate(d.range && d.range[0])} ~ ${this.fmtDate(d.range && d.range[1])}</b>` +
      ` · 生成 <b>${this.fmtTime(d.generated)}</b>`;
    if (d.batchId) meta.append(document.createTextNode(' · 批次 ' + d.batchId));

    const label = document.getElementById('dc-date-label');
    if (label) label.textContent = this.fmtDate(cur[0]);
    if (range) range.textContent = `第 ${idx + 1} / ${dates.length} 个交易日（最新在前）`;
    if (prevB) prevB.disabled = idx >= dates.length - 1;
    if (nextB) nextB.disabled = idx <= 0;

    const avg = cur[5];
    boxS.innerHTML = `
      <div class="dc-stat"><div class="dc-k">交易日</div><div class="dc-v">${this.fmtDate(cur[0])}</div></div>
      <div class="dc-stat"><div class="dc-k">上涨家数</div><div class="dc-v up">${this.fmtNum(cur[2])}</div></div>
      <div class="dc-stat"><div class="dc-k">下跌家数</div><div class="dc-v down">${this.fmtNum(cur[3])}</div></div>
      <div class="dc-stat"><div class="dc-k">平盘家数</div><div class="dc-v">${this.fmtNum(cur[4])}</div></div>
      <div class="dc-stat"><div class="dc-k">平均涨跌幅</div><div class="dc-v ${avg > 0 ? 'up' : avg < 0 ? 'down' : ''}">${avg > 0 ? '+' : ''}${avg}%</div></div>
      <div class="dc-stat"><div class="dc-k">成交量合计</div><div class="dc-v">${this.fmtVol(cur[6])}</div></div>`;

    // 明细按年份按需加载
    const head = '<tr><th>#</th><th>代码</th><th>名称</th><th class="num">开盘</th><th class="num">最高</th>' +
      '<th class="num">最低</th><th class="num">收盘</th><th class="num">涨跌幅</th><th class="num">成交量</th></tr>';
    const loading = `<tr><td colspan="6" class="dc-empty">正在加载 ${cur[0].slice(0, 4)} 年明细…</td></tr>`;
    tbTop.innerHTML = `<thead>${head}</thead><tbody>${loading}</tbody>`;
    tbBot.innerHTML = `<thead>${head}</thead><tbody>${loading}</tbody>`;

    this.busy = true;
    const renderId = this.renderId = (this.renderId || 0) + 1;
    const yearMap = await this.ensureYear(cur[0]);
    if (this.renderId !== renderId) return;
    this.busy = false;
    if (this.curDate !== cur[0]) return;         // 加载期间又切了日期

    if (!yearMap) {
      const body = '<tr><td colspan="9" class="dc-empty">' + cur[0].slice(0, 4) + ' 年榜单加载失败，请刷新重试</td></tr>';
      tbTop.querySelector('tbody').innerHTML = body;
      tbBot.querySelector('tbody').innerHTML = body;
      document.getElementById('dc-foot').setAttribute('role', 'alert');
      document.getElementById('dc-foot').textContent = cur[0].slice(0, 4) + ' 年榜单加载失败，请刷新重试';
      return;
    }
    document.getElementById('dc-foot').removeAttribute('role');
    const detail = yearMap[cur[0]] || { top: [], bottom: [] };
    // 明细行：[code,name,open,high,low,close,pct,vol]（旧切片 5 元素则 OHLC 显示 --）
    const row = (it, i) => {
      const oh = it.length >= 8
        ? `<td class="num">${(+it[2]).toFixed(2)}</td><td class="num">${(+it[3]).toFixed(2)}</td><td class="num">${(+it[4]).toFixed(2)}</td>`
        : '<td class="num">--</td><td class="num">--</td><td class="num">--</td>';
      const j = it.length >= 8 ? 5 : 2;
      const close = it[j], pct = it[j + 1], vol = it[j + 2];
      return `<tr data-code="${it[0]}" data-name="${it[1]}">
      <td class="num">${i + 1}</td>
      <td class="num">${it[0]}</td>
      <td class="wl-name">${it[1]}</td>
      ${oh}
      <td class="num">${(+close).toFixed(2)}</td>
      <td class="num ${pct > 0 ? 'up' : pct < 0 ? 'down' : ''}">${pct > 0 ? '+' : ''}${(+pct).toFixed(2)}%</td>
      <td class="num">${this.fmtVol(vol)}</td></tr>`;
    };
    const empty = '<tr><td colspan="9" class="dc-empty">该日无明细数据</td></tr>';
    tbTop.innerHTML = `<thead>${head}</thead><tbody>${detail.top.map(row).join('') || empty}</tbody>`;
    tbBot.innerHTML = `<thead>${head}</thead><tbody>${detail.bottom.map(row).join('') || empty}</tbody>`;

    [tbTop, tbBot].forEach(tb => tb.querySelectorAll('tbody tr[data-code]').forEach(tr => {
      tr.addEventListener('click', () => {
        const secid = this.secidOf(tr.dataset.code);
        const name = tr.dataset.name;
        if (typeof NavHistory !== 'undefined') NavHistory.push();
        if (typeof enterAnalysis === 'function') enterAnalysis(secid, name);
        else { App.selectSymbol(secid, name); setView('analysis'); }
      });
    }));

    document.getElementById('dc-foot').innerHTML =
      `离线链路：年度 CSV（${this.fmtNum(d.inputRows)} 行）→ 每日涨跌榜 → 结果文件 → 本页展示。` +
      `统计覆盖 ${d.days} 个交易日，明细按年份切片按需加载（已加载 ${Object.keys(this.years).length} 个年份）。`;
  },

  shift(step) {
    if (!this.data) return;
    const dates = this.data.dates;
    const i = dates.findIndex(x => x[0] === this.curDate);
    const j = i + step;
    if (i < 0 || j < 0 || j >= dates.length) return;
    this.curDate = dates[j][0];
    this.render();
  }
};
