// 页面级错误提示条：任何 JS 错误直接显示在页面上，方便排查
(function setupErrorBanner() {
  function showBanner(msg) {
    let b = document.getElementById('err-banner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'err-banner';
      b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:999;background:#7f1d1d;color:#fff;padding:6px 12px;font-size:12px;pointer-events:none;';
      (document.body || document.documentElement).appendChild(b);
    }
    b.textContent = '⚠ 脚本错误: ' + msg;
  }
  window.addEventListener('error', e => showBanner(e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
  window.addEventListener('unhandledrejection', e => showBanner('Promise: ' + (e.reason && e.reason.message || e.reason)));

  // 画线工具按钮兜底委托（document 级，脚本加载即生效）：
  // 即使初始化流程中途被异常打断、内部绑定没挂上，点击「线段/水平线/斐波那契」也绝不静默——
  // 处理函数就绪时正常走画线；未就绪时直接把中断信息亮在错误条上，便于定位。
  document.addEventListener('click', e => {
    const btn = e.target && e.target.closest && e.target.closest('#draw-tools button[data-overlay]');
    if (!btn) return;
    if (typeof window.__drawToolClick === 'function') { window.__drawToolClick(btn); return; }
    showBanner('画线工具的处理函数尚未就绪（初始化流程在更早的步骤中断）——' +
      '请按 F12 打开控制台把红色报错截图反馈；其余红色提示条文字也会标明中断在哪一步');
  }, false);
})();

// 左侧超宽行情表：栏目分组与列定义见 js/watchlist-cols.js（本文件之前加载）。
// 代码 / 名称两列固定，其余列随横向滚动条滚动；所有列始终渲染，不再按面板宽度切换。

// 标记徽标：取标记文字首字符（中文/符号），过长时只显示第一个字，完整文字用 title 展示
function tagChar(t) {
  if (!t) return '';
  const s = String(t).trim();
  if (!s) return '';
  return s.charAt(0);
}

// 主控模块：全局状态 + 事件绑定 + 轮询刷新
const App = {
  secid: '1.000001',   // 默认选中：上证指数
  wlExpanded: false,   // 左侧自选股是否完全展开（= wlMode==='expanded'，图表态判断用）
  wlMode: 'brief',     // 左侧自选股显示模式：hidden 隐藏 / brief 简略 / expanded 展开
  wlNormalW: 244,      // 左侧自选股常规宽度（用于「⤢展开/收起」还原）
  quoteTimer: null,
  recentItems: [],
  recentReady: false,

  // ===== 板块（自选股分组） =====
  // 数据结构：tdx_boards = [{id, name, stocks:[{s,n,t,c}]}]（t=标记文字 c=标记颜色）
  // 当前板块 id 存于 tdx_cur_board；旧 tdx_watchlist 首次自动迁移为默认板块「自选股」
  accountBoards: [],
  boardsSync: new AccountSync('watchlist', 'boards', (boards, result) => {
    App.accountBoards = boards || [];
    if (result?.recentMigrated) {
      App.recentRequest = (App.recentRequest || 0) + 1;
      App.recentItems = Array.isArray(result.recentItems) ? result.recentItems : [];
      App.recentReady = true;
    }
    App.renderWatchlist();
    if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
  }),
  syncWatchlist(token) {
    if (this.boardsSync.change(token)) {
      this.accountBoards = [];
      this.renderWatchlist();
      if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
    }
    return this.boardsSync.refresh();
  },
  async syncRecent(token) {
    const request = this.recentRequest = (this.recentRequest || 0) + 1;
    this.recentReady = false;
    this.recentItems = [];
    if (!token) {
      if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
      return;
    }
    try {
      const result = await API.recentGet(token);
      if (request === this.recentRequest && result.code === 0 && UserMod.token() === token) {
        this.recentItems = Array.isArray(result.list) ? result.list : [];
      }
    } catch (e) { /* 最近浏览失败不影响行情和自选 */ }
    if (request === this.recentRequest && UserMod.token() === token) {
      this.recentReady = true;
      if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
    }
  },
  getBoards() {
    if (this.boardsSync.session || (typeof UserMod !== 'undefined' && UserMod.token())) {
      const boards = structuredClone(this.accountBoards.filter(board =>
        board.kind !== 'recent' && board.id !== '__recent' && String(board.name || '').trim() !== '最近浏览'));
      if (!boards.length) boards.push({ id: 'default', name: '自选股', stocks: [] });
      if (this.recentReady) boards.push({ id: '__recent', name: '最近浏览', kind: 'recent', stocks: structuredClone(this.recentItems).map(x => ({ s: x.s, n: x.n })) });
      const positions = typeof Trade !== 'undefined' ? Trade.state?.positions || {} : {};
      const stocks = Object.entries(positions)
        .filter(([, position]) => (position.shares || 0) > 0)
        .sort((a, b) => (b[1].mktValue || 0) - (a[1].mktValue || 0))
        .map(([s, position]) => ({ s, n: position.name || s.split('.')[1] }));
      if (stocks.length) boards.push({ id: '__positions', name: '持仓', kind: 'positions', stocks });
      return boards;
    }
    try { return JSON.parse(localStorage.getItem('tdx_boards')); } catch (e) { return null; }
  },
  saveBoards(arr) {
    const persistent = arr.filter(board => !['recent', 'positions'].includes(board.kind));
    if (this.boardsSync.session || (typeof UserMod !== 'undefined' && UserMod.token())) {
      if (this.boardsSync.save(persistent)) this.accountBoards = persistent;
      else this.boardsSync.notify('自选股正在同步，请稍后重试');
      return;
    }
    localStorage.setItem('tdx_boards', JSON.stringify(persistent));
  },
  getCurBoard() { return localStorage.getItem('tdx_cur_board') || 'default'; },
  setCurBoard(id) { localStorage.setItem('tdx_cur_board', id); },

  ensureBoards() {
    let boards = this.getBoards();
    if (!boards || !Array.isArray(boards)) {
      let old = [];
      try { old = JSON.parse(localStorage.getItem('tdx_watchlist')) || []; } catch (e) {}
      boards = [{ id: 'default', name: '自选股', stocks: old.map(s => ({ s: String(s) })) }];
      this.saveBoards(boards);
    }
    if (!boards.length) boards = [{ id: 'default', name: '自选股', stocks: [] }];
    const selected = this.getCurBoard();
    if (!boards.find(b => b.id === selected) && !(selected === '__recent' && this.recentReady)) this.setCurBoard(boards[0].id);
    return boards;
  },
  curBoard() {
    const boards = this.ensureBoards();
    return boards.find(b => b.id === this.getCurBoard()) || boards[0];
  },
  // 兼容旧接口：返回当前板块的 secid 列表（北交所迁移 / watchlistEx / search 仍可用）
  getWatchlist() { return this.curBoard().stocks.map(x => x.s); },
  // 旧接口：用 secid 数组重建当前板块（保留已有标记）
  saveWatchlist(list) {
    const boards = this.ensureBoards();
    const b = boards.find(x => x.id === this.getCurBoard());
    if (!b || ['recent', 'positions'].includes(b.kind)) return;
    const oldMap = {}; b.stocks.forEach(x => oldMap[x.s] = x);
    b.stocks = list.map(s => oldMap[s] || { s: String(s) });
    this.saveBoards(boards);
  },

  addToWatchlist(secid, name) {
    // 指数（1.000xxx / 0.399xxx）不入板块
    if (/^1\.000\d{3}$/.test(String(secid || '')) || /^0\.399\d{3}$/.test(String(secid || ''))) return;
    const boards = this.ensureBoards();
    const b = boards.find(x => x.id === this.getCurBoard());
    if (!b || ['recent', 'positions'].includes(b.kind)) return;
    if (!b.stocks.find(x => x.s === secid)) {
      b.stocks.unshift({ s: secid, n: name });
      if (b.stocks.length > 80) b.stocks.pop();
      this.saveBoards(boards);
      API.quote(secid).then(j => {
        if (j.code === 0 && j.data && j.data.f43 > 0) {
          this.recordWlMeta(secid, j.data.f43);
          this.renderWatchlist();
        }
      }).catch(() => {});
    }
    this.renderWatchlist();
  },
  removeFromBoard(secid) {
    const boards = this.ensureBoards();
    const b = boards.find(x => x.id === this.getCurBoard());
    if (!b) return;
    if (b.kind === 'recent') {
      const token = UserMod.token();
      void API.recentDel(token, secid).then(result => {
        if (result.code === 0 && UserMod.token() === token) {
          this.recentItems = Array.isArray(result.list) ? result.list : [];
          this.renderWatchlist();
          if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
        }
      }).catch(() => {});
      return;
    }
    b.stocks = b.stocks.filter(x => x.s !== secid);
    this.saveBoards(boards);
    this.renderWatchlist();
    if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
  },
  // removeFromSource=true → 移动；false → 复制
  copyToBoard(secid, name, targetId, removeFromSource) {
    const boards = this.ensureBoards();
    const src = boards.find(x => x.id === this.getCurBoard());
    const dst = boards.find(x => x.id === targetId);
    if (!src || !dst || ['recent', 'positions'].includes(src.kind) || ['recent', 'positions'].includes(dst.kind) || src.id === dst.id) return;
    if (!dst.stocks.find(x => x.s === secid)) dst.stocks.unshift({ s: secid, n: name });
    if (removeFromSource) src.stocks = src.stocks.filter(x => x.s !== secid);
    this.saveBoards(boards);
    this.renderWatchlist();
    if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
  },
  setStockTag(secid, tag, color) {
    const boards = this.ensureBoards();
    const b = boards.find(x => x.id === this.getCurBoard());
    if (!b || ['recent', 'positions'].includes(b.kind)) return;
    const st = b.stocks.find(x => x.s === secid);
    if (st) { st.t = tag || ''; st.c = color || ''; this.saveBoards(boards); this.renderWatchlist(); }
  },
  reorderCurrentBoard(secids) {
    const boards = this.ensureBoards();
    const b = boards.find(x => x.id === this.getCurBoard());
    if (!b || ['recent', 'positions'].includes(b.kind)) return;
    const map = {}; b.stocks.forEach(x => map[x.s] = x);
    b.stocks = secids.map(s => map[s]).filter(Boolean);
    this.saveBoards(boards);
  },
  createBoard(name) {
    const boards = this.ensureBoards();
    const id = 'b_' + Date.now().toString(36);
    boards.push({ id, name: (name || '新建板块').trim() || '新建板块', stocks: [] });
    this.saveBoards(boards);
    this.setCurBoard(id);
    this.renderWatchlist();
    if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
  },
  renameBoard(id, name) {
    const boards = this.ensureBoards();
    const b = boards.find(x => x.id === id);
    if (b && !['recent', 'positions'].includes(b.kind)) { b.name = (name || b.name).trim() || b.name; this.saveBoards(boards); if (typeof WlBoards !== 'undefined') WlBoards.renderChips(); }
  },
  deleteBoard(id) {
    const boards = this.ensureBoards();
    if (boards.length <= 1) return false;
    const idx = boards.findIndex(x => x.id === id);
    if (idx < 0 || ['recent', 'positions'].includes(boards[idx].kind)) return false;
    boards.splice(idx, 1);
    this.saveBoards(boards);
    if (this.getCurBoard() === id) this.setCurBoard(boards[0].id);
    this.renderWatchlist();
    if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
    return true;
  },
  switchBoard(id) {
    this.setCurBoard(id);
    this.renderWatchlist();
    if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
  },

  async recordRecent(secid, name) {
    if (typeof UserMod === 'undefined' || !UserMod.token || !UserMod.token() || this.isIndexSecid(secid)) return;
    const token = UserMod.token();
    try {
      const result = await API.recentAdd(token, secid, name);
      if (result.code === 0 && UserMod.token() === token) {
        this.recentItems = Array.isArray(result.list) ? result.list : [];
        this.recentReady = true;
        if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
      }
    } catch (e) { /* 最近浏览失败不影响切股 */ }
  },

  // 本地「自选日 / 自选价 / 自选收益」记录：首次见到该股时按当日现价建档，之后固定不变
  getWlMeta() {
    if (this.wlMeta) return this.wlMeta;
    try { this.wlMeta = JSON.parse(localStorage.getItem('tdx_wl_meta')) || {}; } catch (e) { this.wlMeta = {}; }
    return this.wlMeta;
  },
  saveWlMeta(m) {
    this.wlMeta = m;
    try { localStorage.setItem('tdx_wl_meta', JSON.stringify(m)); } catch (e) { /* 忽略配额错误 */ }
  },
  ensureWlMeta(secid, price) {
    const m = this.getWlMeta();
    if (m[secid]) return m[secid];
    if (!(price > 0)) return null;
    const d = new Date();
    const ds = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    m[secid] = { d: ds, p: price };
    this.saveWlMeta(m);
    return m[secid];
  },
  recordWlMeta(secid, price) {
    const m = this.getWlMeta();
    if (!(price > 0) || m[secid]) return;
    const d = new Date();
    const ds = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    m[secid] = { d: ds, p: price };
    this.saveWlMeta(m);
  },

  // 超宽行情表：所有栏目一次渲染，前两列 sticky 固定，其余走横向滚动条
  async renderWatchlist() {
    const list = this.getWatchlist();
    const tb = document.getElementById('watchlist-table');
    if (!tb) return;
    const seq = this.wlSeq = (this.wlSeq || 0) + 1;
    if (!list.length) {
      tb.innerHTML = '<tr><td style="text-align:center;color:var(--dim)">本板块暂无个股<br>搜索添加 · 右键拖动排序</td></tr>';
      this.updateWlCount(0, 0);
      return;
    }
    const fresh = await QuoteBoard.fetchQuotes(list);
    if (seq !== this.wlSeq) return;      // 有更新的渲染已开始，丢弃本次结果
    const map = {};
    for (const secid of list) {
      const quote = fresh[secid] || this.wlEx?.[secid];
      if (quote) map[secid] = quote;
    }
    this.wlEx = map;

    // 合并本地自选记录与派生列（含板块内个股标记 / 本地名称）
    const board = this.curBoard();
    const stockMap = {}; board.stocks.forEach(x => stockMap[x.s] = x);
    const positions = board.kind === 'positions' && typeof Trade !== 'undefined' ? Trade.state?.positions || {} : {};
    const holdDate = secid => {
      const first = (Trade.state?.trades || []).filter(t => t.secid === secid && t.side === 'B' && Number.isFinite(t.t))
        .reduce((min, t) => Math.min(min, t.t), Infinity);
      return Number.isFinite(first)
        ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(first).replace(/\//g, '')
        : null;
    };
    const data = {};
    list.forEach(secid => {
      const d = wlDerive(map[secid] || {});
      const meta = this.ensureWlMeta(secid, d.price);
      if (meta) {
        d.selfDate = meta.d;
        d.selfPrice = meta.p;
        d.selfReturn = (d.price > 0 && meta.p > 0) ? (d.price / meta.p - 1) * 100 : null;
      }
      const entry = stockMap[secid];
      if (entry) { d.tag = entry.t || ''; d.tagColor = entry.c || ''; d.sname = entry.n || ''; }
      d.name = d.name || d.sname || secid.split('.')[1];
      if (board.kind === 'positions') {
        const position = positions[secid] || {};
        d.holdDate = holdDate(secid);
        d.holdCost = Number.isFinite(position.cost) ? position.cost : null;
        d.holdReturn = d.price > 0 && d.holdCost > 0 ? (d.price / d.holdCost - 1) * 100 : null;
        d.readonly = true;
      }
      data[secid] = d;
    });

    const wlHas = v => v != null && v !== '' && !(typeof v === 'number' && !Number.isFinite(v));
    const cols = this.wlHideEmpty
      ? WL_COLS.filter(c => c.fixed || list.some(s => wlHas(data[s][c.k])))
      : WL_COLS;

    const fixedW = wlColWidth;
    const totalW = cols.reduce((s, c) => s + fixedW(c), 0);
    const head = cols.map((c, i) => {
      const gs = WL_GROUP_START[c.g] === i ? ` data-gstart="${c.g}"` : '';
      const tip = c.na ? ' · 数据源暂无此字段' : '';
      const w = fixedW(c);
      return `<th data-g="${c.g}"${gs} style="width:${w}px;min-width:${w}px;max-width:${w}px" title="${c.label}${tip}">${c.label}</th>`;
    }).join('');
    const rows = list.map(secid => {
      const d = data[secid];
      const cells = cols.map(c => this.wlCell(c, d, secid)).join('');
      const nm = (d.name || '').replace(/"/g, '');
      const rowClass = [secid === this.secid ? 'active' : '', d.halted ? 'is-halted' : ''].filter(Boolean).join(' ');
      return `<tr data-secid="${secid}" data-name="${nm}" class="${rowClass}">${cells}</tr>`;
    }).join('');
    // 固定列宽 + 固定表格总宽：表格元素本身不被替换，横向滚动位置在重绘时自然保持，
    // 也避免手动回写 scrollLeft 打断「栏目跳转」的平滑滚动动画。
    tb.style.tableLayout = 'fixed';
    tb.style.width = totalW + 'px';
    tb.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${rows}</tbody>`;
    tb.querySelectorAll('tr[data-secid]').forEach(tr => {
      tr.addEventListener('click', e => {
        if (e.target.dataset.x) {
          this.removeFromBoard(e.target.dataset.x);
          e.stopPropagation();
          return;
        }
        this.selectSymbol(tr.dataset.secid, (tr.querySelector('.wl-name') || {}).textContent?.replace('×', '').trim() || '');
      });
      // 主界面（表格铺满态）双击个股 → 收起表格进入图表分析布局（分时图，与其它列表双击一致）
      tr.addEventListener('dblclick', () => {
        if (!(this.view === 'analysis' && this.wlExpanded)) return;
        pushLandingSnapshot();   // ESC 回退可回到表格主界面
        setWlExpanded(false);
        if (typeof ChartMod !== 'undefined') ChartMod.showMode('trends');
        requestAnimationFrame(() => { try { ChartMod.stageResized(); } catch (e) {} });
      });
    });
    this.updateWlCount(cols.length, cols.filter(c => !c.na).length);
    this.syncWlGroup();
  },

  // 单元格：固定两列单独渲染（名称列带标记徽标与 × 删除按钮）
  wlCell(c, d, secid) {
    if (c.fmt === 'code') return `<td class="num wl-code-cell">${d.code || secid.split('.')[1]}</td>`;
    if (c.fmt === 'name') {
      const tag = d.tag ? `<span class="wl-tag" title="标记：${(d.tag || '').replace(/"/g, '')}" style="background:${d.tagColor || '#facc15'}">${tagChar(d.tag)}</span>` : '';
      const remove = d.readonly ? '' : `<span class="wl-x" data-x="${secid}">×</span>`;
      const halt = d.halted ? '<span class="halt-tag" title="停牌">停</span>' : '';
      return `<td class="wl-name wl-name-cell">${halt}${tag}${d.name || d.code || secid.split('.')[1] || '--'}${remove}</td>`;
    }
    if (d.halted && ['pct', 'price', 'chg', 'volume', 'now', 'turnover', 'amount', 'avg'].includes(c.k)) return '<td class="num na" title="停牌中">--</td>';
    const r = this.wlFmt(c, d);
    return `<td class="num ${r.cls}" title="${r.text}">${r.text}</td>`;
  },

  // 数值 / 文本格式化：无数据显示 '--'，涨红跌绿（中国习惯）
  wlFmt(c, d) {
    const v = d[c.k], f = c.fmt;
    const numeric = ['pct', 'pct0', 'chg', 'price', 'plain', 'num', 'int', 'int0',
      'amount', 'amountSigned', 'vol', 'volSigned', 'yi', 'shares'];
    if (v == null || v === '' || v === '-' || (typeof v === 'number' && !Number.isFinite(v))
        || (numeric.includes(f) && !Number.isFinite(+v))) return { text: '--', cls: 'na' };
    switch (f) {
      case 'pct':        return { text: fmtPct(v), cls: cls(v) };
      case 'pct0':       return { text: fmtNum(v) + '%', cls: '' };
      case 'chg':        return { text: fmtNum(v), cls: cls(v) };
      case 'price':      return +v > 0
        ? { text: fmtNum(v), cls: cmpClass(v, d.preClose) }
        : { text: '--', cls: 'na' };
      case 'plain':      return { text: fmtNum(v), cls: '' };
      case 'num':        return { text: fmtNum(v), cls: '' };
      case 'int':        return { text: String(Math.round(+v)), cls: '' };
      case 'int0':       return { text: Math.round(+v).toLocaleString('zh-CN'), cls: '' };
      case 'amount':     return { text: fmtAmount(v), cls: '' };
      case 'amountSigned': return { text: fmtAmount(v), cls: cls(v) };
      case 'vol':        return { text: fmtVol(v), cls: '' };
      case 'volSigned':  return { text: fmtVol(v), cls: cls(v) };
      case 'yi':         return { text: fmtNum(+v / 1e8), cls: '' };
      case 'shares':     return { text: fmtNum(+v / 1e8), cls: '' };
      case 'date': {
        const s = String(v);
        return { text: /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s.slice(0, 10), cls: '' };
      }
      case 'text':  return { text: String(v), cls: '' };
      case 'form':  return { text: String(v), cls: v === '上行' ? 'up' : v === '下行' ? 'down' : 'flat' };
      default:      return { text: String(v), cls: '' };
    }
  },

  // ===== 栏目导航条 =====
  initWlGroups() {
    const bar = document.getElementById('wl-groups');
    if (!bar || bar.dataset.inited) return;
    bar.dataset.inited = '1';
    bar.innerHTML = `
      <div class="wl-grp-tabs">
        <button type="button" data-act="home" title="回到最左侧">⇤</button>
        <button type="button" data-act="prev" title="向左翻一屏">«</button>
        ${WL_GROUPS.map(g => `<button type="button" data-g="${g.id}">${g.label}</button>`).join('')}
        <button type="button" data-act="next" title="向右翻一屏">»</button>
      </div>
      <div class="wl-grp-tools">
        <label class="wl-hide-empty" title="隐藏所有股票都无数据的栏目"><input type="checkbox" id="wl-hide-empty"> 隐藏空列</label>
        <span class="wl-col-count" id="wl-col-count"></span>
      </div>`;
    const wrap = document.getElementById('watchlist-wrap');
    bar.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.g) return this.gotoWlGroup(b.dataset.g);
      const step = Math.max(200, wrap.clientWidth - 200);
      if (b.dataset.act === 'home') wrap.scrollTo({ left: 0, behavior: 'smooth' });
      if (b.dataset.act === 'prev') wrap.scrollBy({ left: -step, behavior: 'smooth' });
      if (b.dataset.act === 'next') wrap.scrollBy({ left: step, behavior: 'smooth' });
    });
    const chk = document.getElementById('wl-hide-empty');
    chk.checked = !!this.wlHideEmpty;
    chk.addEventListener('change', () => { this.wlHideEmpty = chk.checked; this.renderWatchlist(); });
    // 冻结列之后的第一列左侧作为「当前栏目组」判定基准
    wrap.addEventListener('scroll', () => this.syncWlGroup(), { passive: true });
    // Shift + 滚轮 / 触控板横向滚动
    wrap.addEventListener('wheel', e => {
      if (e.shiftKey && e.deltaY) { wrap.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
  },

  updateWlCount(total, withData) {
    const el = document.getElementById('wl-col-count');
    if (el) el.textContent = `${total} 列 · ${withData} 列可取数`;
  },

  gotoWlGroup(g) {
    const wrap = document.getElementById('watchlist-wrap');
    const th = document.querySelector(`#watchlist-table th[data-gstart="${g}"]`);
    if (!wrap) return;
    if (g === 'base') {
      wrap.scrollTo({ left: 0, behavior: 'auto' });
      return;
    }
    if (!th) return;
    wrap.scrollTo({ left: Math.max(0, th.offsetLeft - 162), behavior: 'smooth' });
  },

  syncWlGroup() {
    const wrap = document.getElementById('watchlist-wrap');
    if (!wrap) return;
    const pos = wrap.scrollLeft + 162 + 6;
    let cur = WL_GROUPS[0].id;
    WL_GROUPS.forEach(g => {
      const th = document.querySelector(`#watchlist-table th[data-gstart="${g.id}"]`);
      if (th && th.offsetLeft <= pos) cur = g.id;
    });
    document.querySelectorAll('#wl-groups button[data-g]').forEach(b => b.classList.toggle('active', b.dataset.g === cur));
    this.wlGroup = cur;
  },

  // 左侧自选股面板：三态切换按钮（隐藏态→简略，其余→隐藏 / 简略↔展开，隐藏态→展开）
  wlModeA() { setWlMode(this.wlMode === 'hidden' ? 'brief' : 'hidden'); },
  wlModeB() { setWlMode(this.wlMode === 'expanded' ? 'brief' : 'expanded'); },

  // 指数不是个股：沪市指数 1.000xxx（上证指数/科创50…）、深市指数 0.399xxx（深证成指/创业板指…）
  // 这类代码一律不允许写入板块，避免双击指数条被误加入自选
  isIndexSecid(secid) {
    return /^(?:1\.000|0\.(?:399|899))\d{3}$/.test(String(secid || ''));
  },

  addToWatchlist(secid, name) {
    if (this.isIndexSecid(secid)) { this.renderWatchlist(); return; }
    if (['recent', 'positions'].includes(this.curBoard().kind)) { this.renderWatchlist(); return; }
    const list = this.getWatchlist();
    if (!list.includes(secid)) {
      list.unshift(secid);
      if (list.length > 50) list.pop();
      this.saveWatchlist(list);
      // 记录加入时的价格，用于「自选日 / 自选价 / 自选收益%」
      API.quote(secid).then(j => {
        if (j.code === 0 && j.data && j.data.f43 > 0) {
          this.recordWlMeta(secid, j.data.f43);
          this.renderWatchlist();
        }
      }).catch(() => {});
    }
    this.renderWatchlist();
  },

  // ===== 顶部指数行情条 =====
  async renderIndices() {
    const j = await API.indices();
    if (j.code !== 0) return;
    // 指数代码 → 东财 secid（市场前缀：沪 1 / 深 0），用于双击打开分时图
    const INDEX_SECID = { '000001': '1.000001', '399001': '0.399001', '399006': '0.399006', '000688': '1.000688' };
    document.getElementById('index-ticker').innerHTML = j.list.map(s =>
      `<div class="idx-item" data-secid="${INDEX_SECID[s.f12] || ('1.' + s.f12)}" data-name="${s.f14}"><span class="n">${s.f14}</span>
       <span class="num ${cls(s.f3)}">${fmtNum(s.f2)}</span>
       <span class="num pct ${cls(s.f3)}">${fmtPct(s.f3)}</span></div>`).join('');
  },

  // ===== 选中股票：头部摘要 + 盘口 + 图表 =====
  async selectSymbol(secid, name) {
    const selection = this.symbolSelection = (this.symbolSelection || 0) + 1;
    if (typeof QuoteBoard !== 'undefined') QuoteBoard.activeSecid = secid;
    void this.recordRecent(secid, name);
    // 分析页内直接换股（板块卡片/分时排行等路径）也是一步导航，供 ESC 回退；
    // enterAnalysis 已压过栈，用 _suppress 避免同一次跳转记两步；
    // 主界面（表格铺满）里单击浏览不压栈，避免 ESC 回退到图表态
    if (this.view && this.view !== 'quote' && !this.wlExpanded && this.secid && this.secid !== secid) NavHistory.push();
    if (this.secid !== secid) {
      ChartMod.symbolName = name || '';
      document.getElementById('symbol-head').textContent = (name || secid.split('.')[1]) + ' · 正在读取报价…';
      document.getElementById('orderbook').textContent = '正在读取盘口…';
      this.detailsMessage('正在读取逐笔成交…');
      document.getElementById('sb-list').replaceChildren();
      document.getElementById('sb-count').textContent = '';
    }
    this.secid = secid;
    document.getElementById('stock-community').href = '/community/?secid=' + encodeURIComponent(secid);
    // 换股时清空板块缓存与各组展开状态，避免短暂显示上一只股票的板块
    this.sbData = [];
    this.sbExpanded.groups = {};
    name && (ChartMod.symbolName = name);
    this.renderSymbolHead();
    this.refreshOrderbook();
    this.refreshDetails();
    const kj = await ChartMod.load(secid, name);
    if (selection !== this.symbolSelection || secid !== this.secid) return;
    // 北交所旧代码自动迁移（如 430047 → 920047），同步更新自选股
    if (kj && kj.migrated && kj.symbol) {
      const newSecid = secid.split('.')[0] + '.' + kj.symbol;
      this.secid = newSecid;
      document.getElementById('stock-community').href = '/community/?secid=' + encodeURIComponent(newSecid);
      ChartMod.secid = newSecid;
      const wl = this.getWatchlist();
      if (wl.includes(secid)) {
        this.saveWatchlist(wl.map(x => (x === secid ? newSecid : x)));
        this.renderWatchlist();
      }
      this.renderSymbolHead();
      this.refreshOrderbook();
      this.refreshDetails();
    }
    this.renderWatchlist();
    if (this.view !== 'quote') this.renderStockBoards();
  },

  showStockRetry(element, message, label, retry) {
    if (element.querySelector('.stock-retry')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stock-retry';
    button.textContent = label;
    button.addEventListener('click', async () => {
      button.setAttribute('aria-busy', 'true');
      if (button.dataset.loading) return;
      button.dataset.loading = 'true';
      try { await retry(); }
      finally {
        delete button.dataset.loading;
        button.removeAttribute('aria-busy');
      }
    });
    element.replaceChildren(document.createTextNode(message), button);
  },

  detailsMessage(message) {
    const table = document.getElementById('details-table');
    table.replaceChildren();
    const cell = table.createTBody().insertRow().insertCell();
    cell.textContent = message;
    return cell;
  },

  async fetchSelectedStock(kind) {
    const { secid, symbolSelection } = this;
    const pending = this.stockRequests ||= {};
    const previous = pending[kind];
    if (previous?.secid === secid && previous.symbolSelection === symbolSelection) return;
    const request = { secid, symbolSelection };
    pending[kind] = request;
    try {
      const result = await API[kind](secid, { signal: AbortSignal.timeout(25000) }).catch(() => null);
      if (this.secid === secid && this.symbolSelection === symbolSelection) return result;
    } finally {
      if (pending[kind] === request) delete pending[kind];
    }
  },

  async renderSymbolHead() {
    const secid = this.secid;
    const j = await this.fetchSelectedStock('quote');
    if (j === undefined) return;
    if (j?.code !== 0 || !j.data || j.data.f43 == null || j.data.f43 === '-') {
      this.showStockRetry(document.getElementById('symbol-head'),
        (ChartMod.symbolName || secid.split('.')[1]) + ' · 报价暂不可用', '重试报价', () => this.renderSymbolHead());
      return;
    }
    const d = j.data;
    const price = d.f43, pct = d.f170, chg = d.f169;
    document.getElementById('symbol-head').innerHTML = `
      <span class="name">${ChartMod.symbolName || d.f58 || ''}</span>
      <span class="price num ${cls(pct)}">${fmtNum(price)}</span>
      <span class="num ${cls(pct)}">${fmtNum(chg)} ${fmtPct(pct)}</span>
      <span class="sub">最高 <b class="num ${cls(d.f170)}">${fmtNum(d.f44)}</b></span>
      <span class="sub">最低 <b class="num ${cls(d.f170)}">${fmtNum(d.f45)}</b></span>
      <span class="sub">今开 <b class="num">${fmtNum(d.f46)}</b></span>
      <span class="sub">成交量 <b class="num">${fmtVol(d.f47)}</b></span>
      <span class="sub">成交额 <b class="num">${fmtAmount(d.f48)}</b></span>
      <span class="sub">换手 <b class="num">${fmtNum(d.f168)}%</b></span>
      <span class="sub">量比 <b class="num">${fmtNum(d.f50)}</b></span>
      <span class="sub">总市值 <b class="num">${fmtAmount(d.f116)}</b></span>
      <span class="sub">PE <b class="num">${fmtNum(d.f162)}</b></span>`;
  },

  async refreshOrderbook() {
    const j = await this.fetchSelectedStock('orderbook');
    if (j === undefined) return;
    if (j?.code !== 0 || !j.data || j.data.f43 == null || j.data.f43 === '-') {
      this.showStockRetry(document.getElementById('orderbook'), '盘口暂不可用', '重试盘口', () => this.refreshOrderbook());
      return;
    }
    const d = j.data;
    const price = d.f43, pct = d.f170;
    const row = (label, p, v) => {
      if (p == null || p === '-') return '';
      return `<div class="ob-row"><span class="l">${label}</span><span class="m num ${cls(p - d.f60)}">${fmtNum(p)}</span><span class="r num">${v || '--'}</span></div>`;
    };
    // stock/get 字段：f31~f40 卖5→卖1，f11~f20 买5→买1。
    // 注意 f20 是买一量(手)，不是总市值；市值要用 f116(总)/f117(流通)，单位元。
    // clist/ulist 的 f20/f21 才是市值，两个接口含义不同，不能混用。
    const asks = [[d.f31, d.f32, '卖5'], [d.f33, d.f34, '卖4'], [d.f35, d.f36, '卖3'], [d.f37, d.f38, '卖2'], [d.f39, d.f40, '卖1']];
    const bids = [[d.f19, d.f20, '买1'], [d.f17, d.f18, '买2'], [d.f15, d.f16, '买3'], [d.f13, d.f14, '买4'], [d.f11, d.f12, '买5']];
    const askHtml = asks.filter(a => a[0] != null && a[0] !== '-' && +a[0] > 0).map(a => row(a[2], a[0], fmtVol(a[1]))).join('');
    const bidHtml = bids.filter(b => b[0] != null && b[0] !== '-' && +b[0] > 0).map(b => row(b[2], b[0], fmtVol(b[1]))).join('');
    document.getElementById('orderbook').innerHTML = `
      <div class="ob-head"><span>${d.f58 || ChartMod.symbolName || ''}</span><span class="p num ${cls(pct)}">${fmtNum(price)}</span><span class="num ${cls(pct)}">${fmtPct(pct)}</span></div>
      ${askHtml}
      <div class="ob-row" style="border-top:1px solid var(--border);border-bottom:1px solid var(--border);margin:2px 0">
        <span class="l">昨收</span><span class="m num">${fmtNum(d.f60)}</span><span class="r"></span></div>
      ${bidHtml}
      <div class="ob-sub">
        <span>总市值 <b class="num">${fmtAmount(d.f116)}</b></span><span>流通 <b class="num">${fmtAmount(d.f117)}</b></span>
        <span>振幅 <b class="num">${fmtNum(d.f171)}%</b></span><span>换手 <b class="num">${fmtNum(d.f168)}%</b></span>
      </div>`;
  },

  async refreshDetails() {
    const j = await this.fetchSelectedStock('details');
    if (j === undefined) return;
    if (j?.code !== 0 || !Array.isArray(j.list)) {
      const table = document.getElementById('details-table');
      if (!table.querySelector('.stock-retry')) {
        this.showStockRetry(this.detailsMessage(''), '逐笔成交暂不可用', '重试逐笔成交', () => this.refreshDetails());
      }
      return;
    }
    if (!j.list.length) {
      this.detailsMessage('暂无逐笔成交');
      return;
    }
    const rows = j.list.slice(-80).reverse().map(t => {
      const c = t.flag === 2 ? 'up' : t.flag === 1 ? 'down' : 'flat';
      return `<tr><td class="num">${t.time.slice(-8)}</td>
        <td class="num">${t.price.toFixed(2)}</td>
        <td class="num">${t.volume}</td>
        <td class="num ${c}">${t.flag === 2 ? 'B' : t.flag === 1 ? 'S' : '·'}</td></tr>`;
    }).join('');
    document.getElementById('details-table').innerHTML =
      `<thead><tr><th>时间</th><th>价格</th><th>量</th><th>向</th></tr></thead><tbody>${rows}</tbody>`;
  },

  // ===== 个股所属板块涨幅榜（图表下方）：行业 / 概念 / 地域 / 风格 分组 =====
  sbData: [],                              // 最近一次接口数据，展开/收起时直接重绘，不重复请求
  sbExpanded: { all: localStorage.getItem('tdx_sb_expanded') === '1', groups: {} }, // 整体展开（持久化）、各组「更多」状态
  sbLimit: { 行业: 3, 概念: 6, 地域: 2, 风格: 6, 板块: 4 },
  sbOrder: ['行业', '概念', '地域', '风格', '板块'],

  renderBoardList() {
    const el = document.getElementById('sb-list');
    const cnt = document.getElementById('sb-count');
    const wrap = document.getElementById('stock-boards');
    if (!el || !cnt || !wrap) return;
    const list = this.sbData || [];
    if (!list.length) { el.innerHTML = '<span class="sb-empty">该股票暂无相关板块数据</span>'; cnt.textContent = ''; return; }
    const groups = new Map();
    list.forEach(b => {
      const t = b.typeLabel || b.type || '板块';
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(b);
    });
    const keys = [...groups.keys()].sort((a, b) => {
      const ia = this.sbOrder.indexOf(a), ib = this.sbOrder.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    cnt.textContent = `共 ${list.length} 个 · ` + keys.map(k => `${k} ${groups.get(k).length}`).join(' / ');
    const card = b => {
      const c = cls(b.pct);
      const leaderTxt = b.leader && b.leader.name
        ? `领涨 ${b.leader.name} <b class="${cls(b.leader.pct)}">${fmtPct(b.leader.pct)}</b>`
        : '领涨 —';
      const rankTxt = b.rank != null ? `第 ${b.rank}/${b.count || '?'}` : (b.count ? `共 ${b.count} 家` : '排名 —');
      return `<div class="sb-card ${c}" data-bk="${b.code}" data-name="${b.name}" title="点击查看「${b.name}」板块成分">
        <span class="sb-line"><span class="sb-name">${b.name}</span><span class="sb-pct ${c}">${fmtPct(b.pct)}</span></span>
        <span class="sb-line sb-meta"><span class="sb-leader">${leaderTxt}</span><span class="sb-rank">${rankTxt}</span></span>
      </div>`;
    };
    el.innerHTML = keys.map(t => {
      const all = groups.get(t);
      const open = !!this.sbExpanded.groups[t];
      const lim = this.sbLimit[t] || 4;
      const shown = open ? all : all.slice(0, lim);
      const rest = all.length - shown.length;
      const more = all.length > lim
        ? `<button type="button" class="sb-more" data-group="${t}" data-action="${open ? 'less' : 'more'}">${open ? '收起 ▴' : `更多 ${rest} 个 ▾`}</button>`
        : '';
      return `<section class="sb-group">
        <div class="sb-group-head"><span class="sb-group-name">${t}</span><span class="sb-group-count">${all.length}</span>${more}</div>
        <div class="sb-grid">${shown.map(card).join('')}</div>
      </section>`;
    }).join('');
    wrap.classList.toggle('sb-expanded', !!this.sbExpanded.all);
    const toggle = document.getElementById('sb-toggle');
    if (toggle) {
      toggle.textContent = this.sbExpanded.all ? '收起 ▴' : '展开 ▾';
      toggle.onclick = () => {
        const next = !this.sbExpanded.all;
        this.sbExpanded.all = next;
        localStorage.setItem('tdx_sb_expanded', next ? '1' : '0');
        this.renderBoardList();
        // 展开时给板块榜更多高度（只放大、不缩小），收起后还原拖动前的比例
        if (typeof window.syncZoneLayout === 'function') {
          if (next) {
            App.zoneBeforeExpand = App.zoneRatio;
            window.syncZoneLayout(Math.max(App.zoneRatio || 0.3, 0.46));
          } else {
            window.syncZoneLayout(App.zoneBeforeExpand || App.zoneRatio || 0.3);
          }
        }
      };
    }
    el.querySelectorAll('.sb-card').forEach(c => {
      c.addEventListener('click', () => {
        // 跳到行情报价的「板块」视图，打开该板块成分股
        setView('quote');
        if (typeof QuoteBoard !== 'undefined') QuoteBoard.openSector(c.dataset.bk, c.dataset.name);
      });
    });
    el.querySelectorAll('.sb-more').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        this.sbExpanded.groups[btn.dataset.group] = btn.dataset.action === 'more';
        this.renderBoardList();
      });
    });
  },

  async renderStockBoards() {
    const wrap = document.getElementById('stock-boards');
    const el = document.getElementById('sb-list');
    const cnt = document.getElementById('sb-count');
    if (!wrap || !el) return;
    // 面板常驻显示（不再整体隐藏成空白）
    wrap.classList.remove('hidden');
    if (typeof window.syncZoneLayout === 'function') window.syncZoneLayout();
    if (!this.secid) { el.innerHTML = '<span class="sb-empty">请选择个股</span>'; cnt.textContent = ''; return; }
    if (!this.sbData.length) {
      el.innerHTML = '<span class="sb-empty">板块数据加载中…</span>';
      cnt.textContent = '';
    }
    try {
      const j = await API.stockBoards(this.secid);
      this.sbData = (j.code === 0 && j.list) ? j.list : [];
      this.renderBoardList();
    } catch (e) {
      el.innerHTML = '<span class="sb-empty">板块数据加载失败，稍后重试</span>';
    }
  },

  // ===== 搜索 =====
  searchTimer: null,
  async doSearch(input) {
    const box = document.getElementById('search-list');
    if (!input.trim()) { box.classList.add('hidden'); return; }
    const j = await API.search(input);
    if (j.code !== 0 || !j.list.length) { box.classList.add('hidden'); return; }
    box.innerHTML = j.list.map(s =>
      `<div class="search-item" data-secid="${s.secid}" data-code="${s.code}" data-name="${s.name}">
        <span>${s.code} ${s.name}</span><span style="color:var(--dim)">${s.type || ''}</span>
      </div>`).join('');
    box.classList.remove('hidden');
    box.querySelectorAll('.search-item').forEach(item => {
      item.addEventListener('click', () => {
        box.classList.add('hidden');
        document.getElementById('search-input').value = '';
        enterAnalysis(item.dataset.secid, item.dataset.name);
      });
    });
  }
};

// ===== 主界面视图切换：'quote' = 行情报价（通达信式 board，默认 landing）；
// 'analysis' = 个股分析（原 K线界面）；'user' = 用户模块（子页：账户信息/模拟交易/委托信息/密码修改/用户登录）=====
let userPage = 'account';   // 用户模块当前子页（默认：账户总览首页）
let resumeStockOrder;
let resumeTradePage = false;

function accountReturnUrl() {
  if (location.pathname !== '/account/') return null;
  const target = new URLSearchParams(location.search).get('returnTo');
  if (!target) return null;
  try {
    const url = new URL(target, location.origin);
    const allowed = ['/', '/terminal/', '/history/', '/market/', '/data-center/', '/account/', '/community/', '/returns/'];
    const params = new URLSearchParams(url.search);
    const loginPage = (url.pathname === '/account/' && params.get('panel') === 'login') ||
      (url.pathname === '/' && params.get('view') === 'user' && params.get('panel') === 'login');
    return url.origin === location.origin && allowed.includes(url.pathname) && !loginPage ? url.href : null;
  } catch {
    return null;
  }
}

function isLoginRoute() {
  const params = new URLSearchParams(location.search);
  return (location.pathname === '/account/' && params.get('panel') === 'login') ||
    (location.pathname === '/' && params.get('view') === 'user' && params.get('panel') === 'login');
}

function loginRouteUrl() {
  const target = location.pathname + location.search;
  return '/account/?' + new URLSearchParams({ panel: 'login', returnTo: target }).toString();
}

function requireLogin() {
  if (typeof UserMod !== 'undefined' && UserMod.isLogin()) return true;
  if (!isLoginRoute()) location.replace(loginRouteUrl());
  return false;
}

function finishSignIn(ready) {
  const resume = resumeStockOrder;
  resumeStockOrder = undefined;
  if (App.view === 'user' && userPage === 'login') {
    if (resume) { void resume(ready); return; }
    const destination = accountReturnUrl();
    if (destination) { location.replace(destination); return; }
    if (resumeTradePage) { setUserPage('trade'); return; }
  }
  setUserPage('account');
}

// 用户模块子页 → 面板 id 映射
const USER_PANELS = {
  account: 'panel-account', trade: 'panel-trade', orders: 'panel-orders',
  password: 'panel-password', login: 'panel-login', profile: 'panel-profile',
  record: 'panel-record',
  community: 'panel-community', returns: 'panel-profit-rank'
};

// 用户模块子页切换：顶部标签按钮已删除，各子页由账户总览首页下钻进入
function setUserPage(pg) {
  if (!USER_PANELS[pg]) pg = 'account';
  if (pg === 'trade' && !UserMod.token()) {
    resumeTradePage = true;
    pg = 'login';
  } else if (pg !== 'login') resumeTradePage = false;
  userPage = pg;
  if (App.view === 'user') {
    const tradeNav = document.querySelector('#main-nav .nav-trading');
    const accountNav = document.querySelector('#main-nav [data-view="user"]');
    const trading = pg === 'trade' || pg === 'orders' || (pg === 'login' && resumeTradePage);
    if (trading) {
      tradeNav?.setAttribute('aria-current', 'page');
      accountNav?.removeAttribute('aria-current');
    } else {
      tradeNav?.removeAttribute('aria-current');
      if (pg !== 'community') accountNav?.setAttribute('aria-current', 'page');
      else accountNav?.removeAttribute('aria-current');
    }
  }
  if (pg !== 'login') resumeStockOrder = undefined;
  document.body.dataset.userPage = pg;
  document.querySelectorAll('#user-view .panel-page').forEach(p => p.classList.add('hidden'));
  const panel = document.getElementById(USER_PANELS[pg]);
  if (panel) panel.classList.remove('hidden');
  const communityLink = document.querySelector('#main-nav [data-path="/community/"]');
  const showingCommunity = App.view === 'user' && pg === 'community';
  document.querySelector('#main-nav a[href="/market/"]')?.toggleAttribute('data-section-current', showingCommunity);
  if (showingCommunity) communityLink?.setAttribute('aria-current', 'page');
  else communityLink?.removeAttribute('aria-current');
  // 子页（非账户总览）显示「‹ 返回」按钮
  const back = document.getElementById('user-back-btn');
  if (back) back.classList.toggle('hidden', pg === 'account');
  if (pg === 'trade' && typeof Trade !== 'undefined') {
    Trade.render();
    requestAnimationFrame(() => Trade.drawEquity());
  }
  if (typeof UserMod !== 'undefined') {
    if (pg === 'account') UserMod.refreshAccount();
    if (pg === 'record') AccountRecord.load();
    if (pg === 'orders') UserMod.renderOrders();
    UserMod.syncSession();
    UserMod.syncGates();
  }
}

function setView(v) {
  if (v !== 'user') resumeStockOrder = undefined;
  App.view = v;
  if (typeof QuoteBoard !== 'undefined') {
    if (v !== 'quote') QuoteBoard.stopLive();
    else if (QuoteBoard.kind === 'quote' && QuoteBoard._vbData) { QuoteBoard.startLive(); QuoteBoard.resumeBackground?.(); }
  }
  document.body.classList.toggle('view-quote', v === 'quote');
  document.body.classList.toggle('view-analysis', v === 'analysis');
  document.body.classList.toggle('view-offline', v === 'offline');
  document.body.classList.toggle('view-hist', v === 'hist');
  document.body.classList.toggle('view-user', v === 'user');
  document.body.classList.toggle('view-market', v === 'market');
  const mainNav = document.getElementById('main-nav');
  mainNav?.querySelectorAll('a[data-view]').forEach(link => {
    const selected = link.dataset.view === v &&
      !(v === 'user' && ['/community/', '/returns/'].includes(location.pathname));
    link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const routeForView = { hist: '/history/', offline: '/data-center/' };
  if (v !== 'user') mainNav?.querySelector('.nav-trading')?.removeAttribute('aria-current');
  mainNav?.querySelectorAll('a[data-path]').forEach(link => {
    if (link.dataset.path === routeForView[v]) {
      link.setAttribute('aria-current', 'page');
    } else link.removeAttribute('aria-current');
  });
  const marketNav = document.querySelector('#main-nav a[href="/market/"]');
  if (v === 'market') marketNav?.setAttribute('aria-current', 'page');
  else marketNav?.removeAttribute('aria-current');
  if (v !== 'user') marketNav?.removeAttribute('data-section-current');
  mainNav?.querySelector('[data-view="quote"]')?.toggleAttribute('data-section-current', v === 'analysis');
  mainNav?.querySelector('[data-path="/data-center/"]')?.toggleAttribute('data-section-current', v === 'hist');
  // 进入个股分析：图表容器刚从 display:none 恢复，需要重算尺寸与参数行定位
  if (v === 'analysis') {
    requestAnimationFrame(() => { try { ChartMod.stageResized(); } catch (e) {} });
  }
  // 进入用户模块：按当前子页重绘（画布可见后尺寸才正确）
  if (v === 'user') setUserPage(userPage);
  // 进入数据中心：读取离线批处理结果（首次加载后复用缓存，点刷新才重读）
  if (v === 'offline' && typeof OfflinePage !== 'undefined') {
    try { OfflinePage.render(); } catch (e) { /* 结果文件缺失时页面自会提示 */ }
  }
  // 进入历史查询：连接本机历史服务（首次后缓存，切回不重复拉元数据）
  if (v === 'hist' && typeof HistPage !== 'undefined') {
    try { HistPage.render(); } catch (e) { /* 历史服务未启动时页面自会提示 */ }
  }
}

// ===== ESC 导航回退：浏览器式「上一步」历史栈 =====
// 每次界面跳转（主界面标签切换 / 板块列表 ↔ 成分股 / 打开个股 / 分析页内换股）前压入当前状态快照；
// 按 ESC 或点「← 返回」弹出栈顶并恢复，实现逐步回退至上一步。
const NavHistory = {
  stack: [], MAX: 60,
  _restoring: false,   // 回退恢复过程中触发的导航不再压栈
  _suppress: false,    // enterAnalysis 内部联动的 selectSymbol 不重复压栈
  snap() {
    const qb = typeof QuoteBoard !== 'undefined' ? QuoteBoard : {};
    const wrap = document.getElementById('qb-wrap');
    return {
      view: App.view || 'quote',
      kind: qb.kind || 'quote',
      sectorType: qb._sectorType || 'industry',
      sectorBk: qb.sectorBk || '',
      sectorName: qb.sectorName || '',
      quoteScroll: App.view === 'quote' && ['quote', 'rank', 'sectorStocks'].includes(qb.kind)
        ? { top: wrap.scrollTop, left: wrap.scrollLeft } : null,
      quoteFocus: App.view === 'quote' ? qb.rowFocus?.() : null,
      secid: App.secid || '',
      name: (typeof ChartMod !== 'undefined' && ChartMod.symbolName) || '',
      mode: (typeof ChartMod !== 'undefined' && ChartMod.mode) || 'kline',
      klt: typeof ChartMod !== 'undefined' ? ChartMod.klt : undefined,
      userPage: (typeof userPage !== 'undefined' ? userPage : 'trade')
    };
  },
  same(a, b) {
    return a && b && a.view === b.view && a.kind === b.kind && a.sectorType === b.sectorType &&
      a.sectorBk === b.sectorBk && a.sectorName === b.sectorName && a.secid === b.secid &&
      a.mode === b.mode && a.klt === b.klt && a.userPage === b.userPage;
  },
  push() {
    if (this._restoring || this._suppress) return;
    const s = this.snap();
    if (this.same(this.stack[this.stack.length - 1], s)) return;   // 重复触发不压栈
    this.stack.push(s);
    if (this.stack.length > this.MAX) this.stack.shift();
  },
  back() {
    if (!this.stack.length) return false;
    let target = this.stack.pop();
    // 栈顶与当前界面相同的冗余记录（如重复打开同一只票）直接跳过，避免 ESC 按了没反应
    while (this.stack.length && this.same(target, this.snap())) target = this.stack.pop();
    this.restore(target);
    return true;
  },
  restore(s) {
    this._restoring = true;
    try {
      if (s.view === 'analysis') {
        setView('analysis');
        if (!s.secid) {
          setWlExpanded(true);                       // 落地主界面（表格铺满）
        } else {
          if (App.wlExpanded) setWlExpanded(false);  // 图表布局：从主界面回退时收起表格
          ChartMod.showMode(s.mode === 'trends' ? 'trends' : 'kline', s.klt);
          if (s.secid && s.secid !== App.secid) App.selectSymbol(s.secid, s.name);
          requestAnimationFrame(() => { try { ChartMod.stageResized(); } catch (e) {} });
        }
      } else if (s.view === 'user') {
        setView('user');
        if (s.userPage) setUserPage(s.userPage);
      } else if (s.view === 'offline' || s.view === 'hist' || s.view === 'market') {
        setView(s.view);
      } else {
        setView('quote');
        if (QuoteBoard.kind === s.kind && s.quoteScroll &&
            (s.kind !== 'sectorStocks' || s.sectorBk === QuoteBoard.sectorBk)) {
          const wrap = document.getElementById('qb-wrap');
          wrap.scrollTop = s.quoteScroll.top;
          wrap.scrollLeft = s.quoteScroll.left;
          QuoteBoard.vbRender(true);
          QuoteBoard.restoreRowFocus(s.quoteFocus);
        } else if (s.kind === 'sectorStocks' && s.sectorBk) {
          QuoteBoard.openSector(s.sectorBk, s.sectorName);
        } else {
          QuoteBoard.activateTab(s.kind || 'quote');
          if (s.kind === 'sector' && s.sectorType && s.sectorType !== QuoteBoard._sectorType) {
            QuoteBoard.loadSector(s.sectorType);
          }
        }
      }
    } finally { setTimeout(() => { this._restoring = false; }, 0); }
  }
};

// 打开某只个股：切换到「个股分析」视图并加载其行情；trends=进入分时图
// （不再自动加入自选股：加自选只能通过右键菜单「加入自选股」或左侧面板手动添加）
// 压入「个股分析主界面（表格铺满）」快照：secid 临时置空，使 ESC 回退能回到主界面而非上一只个股
function pushLandingSnapshot() {
  const keep = App.secid;
  App.secid = '';
  NavHistory.push();
  App.secid = keep;
}

function enterAnalysis(secid, name, opts) {
  const focusBack = App.view === 'quote' && QuoteBoard.rowFocus();
  if (App.wlExpanded) pushLandingSnapshot();   // 主界面 → 图表：ESC 回退回到主界面
  else NavHistory.push();                      // 记录跳转前状态，供 ESC 回退
  NavHistory._suppress = true;
  try {
    if (App.wlExpanded) {     // 从主界面（表格铺满态）经搜索/其它入口进入 → 先收起表格
      setWlExpanded(false);
      requestAnimationFrame(() => { try { ChartMod.stageResized(); } catch (e) {} });
    }
    setView('analysis');
    if (opts && opts.trends) ChartMod.showMode('trends');
    App.selectSymbol(secid, name);
    if (focusBack) document.getElementById('stock-back')?.focus({ preventScroll: true });
  } finally { NavHistory._suppress = false; }
}

// 行表格选中 → 切换股票（panels/trade 共用）：点击即进入个股分析
function bindRowSelect(tb) {
  tb.querySelectorAll('tr[data-secid]').forEach(tr => {
    tr.addEventListener('click', e => {
      const cell = tr.querySelector('.wl-name');
      enterAnalysis(tr.dataset.secid, cell ? cell.textContent.trim() : '');
    });
  });
}

// ===== 可拖动分区 =====
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// 底部面板展开高度记忆（收起后再展开能回到原来高度）
let bottomSavedH = 250;

// 左侧自选股：三态显示模式（hidden 隐藏 / brief 简略 / expanded 展开）。
// expanded：表格铺满整行，图表/盘口整体隐藏（display:none）；
// brief：常规宽度（App.wlNormalW），可拖拽调节；
// hidden：面板收窄到只剩一列小按钮（简略/展开）。
// 按钮规则：隐藏态显示[简略,展开]；简略态显示[隐藏,展开]；展开态显示[隐藏,简略]。
function setWlMode(mode, widthPx) {
  App.wlMode = mode;
  App.wlExpanded = mode === 'expanded';   // 旧布尔标记保持兼容（图表态判断用）
  document.body.classList.toggle('wl-expanded', mode === 'expanded');
  document.body.classList.toggle('wl-hidden', mode === 'hidden');
  try { localStorage.setItem('tdx_wl_mode', mode); } catch (e) {}
  const a = document.getElementById('wl-btn-a');
  const b = document.getElementById('wl-btn-b');
  const labels = { hidden: ['简略', '展开'], brief: ['隐藏', '展开'], expanded: ['隐藏', '简略'] };
  if (a) a.textContent = labels[mode][0];
  if (b) b.textContent = labels[mode][1];
  const wl = document.getElementById('watchlist-panel');
  if (mode === 'expanded') {
    wl.style.width = (Math.round(innerWidth) - 14) + 'px';
  } else if (widthPx != null) {
    wl.style.width = widthPx + 'px';
    App.wlNormalW = widthPx;
  } else if (mode === 'brief') {
    wl.style.width = (App.wlNormalW || 244) + 'px';
  }
  App.renderWatchlist();
}

// 旧二态接口兼容（拖拽吸附等内部调用）
function setWlExpanded(on, widthPx) { setWlMode(on ? 'expanded' : 'brief', widthPx); }

function initSplitters() {
  const wl = document.getElementById('watchlist-panel');
  const rp = document.getElementById('right-panel');
  const bp = document.getElementById('bottom-panel');
  const tabs = document.getElementById('bottom-tabs');

  // 恢复上次布局
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('tdx_layout')) || {}; } catch (e) { saved = {}; }
  App.wlNormalW = clamp(saved.wl || 244, 140, 420);
  wl.style.width = App.wlNormalW + 'px';
  // 恢复上次的显示模式（隐藏/简略；展开态刷新后回简略，避免启动即铺满）
  let wlMode = 'brief';
  try { wlMode = localStorage.getItem('tdx_wl_mode') || 'brief'; } catch (e) {}
  setWlMode(App.wlExpanded ? 'expanded' : wlMode === 'hidden' ? 'hidden' : 'brief');
  if (saved.rp) rp.style.width = clamp(saved.rp, 180, 420) + 'px';
  // 底部面板：刷新后默认收起（界面只剩一条标签条，行情表占满全屏）；
  // 高度记忆保留，点「展开」/排行榜/双击分隔条时还原到之前的高度
  bottomSavedH = clamp(saved.bp || 250, 100, Math.round(innerHeight * 0.96));
  bp.classList.add('collapsed');
  bp.style.height = '0px';
  document.body.classList.add('bottom-collapsed');
  const bToggle = document.getElementById('bottom-toggle');
  if (bToggle) bToggle.textContent = '展开 ▴';
  const save = () => localStorage.setItem('tdx_layout', JSON.stringify({
    wl: App.wlExpanded ? (App.wlNormalW || 244) : (clamp(parseInt(wl.style.width) || 244, 140, 420)),
    rp: parseInt(rp.style.width) || 265,
    bp: bp.classList.contains('collapsed') ? bottomSavedH : (Math.round(bp.getBoundingClientRect().height) || bottomSavedH),
    zone: Math.round((App.zoneRatio || 0.3) * 1000) / 1000   // 图表 ↔ 板块榜高度比例
  }));

  // 通用拖拽：pointer 事件挂在 window 上，出窗口也不丢
  function drag(handle, onMove, onEnd) {
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      const move = ev => onMove(ev);
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        handle.classList.remove('active');
        document.body.classList.remove('dragging-col', 'dragging-row');
        save();
        if (onEnd) onEnd();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      handle.classList.add('active');
      document.body.classList.add(handle.classList.contains('v-split') ? 'dragging-col' : 'dragging-row');
    });
  }

  // 竖向分隔条：调节两侧面板宽度。
  // 左侧采用“二态钉住”：常规态图表/盘口始终正常显示；拖过 EXPAND_AT 即干净吸附全屏（隐藏），
  // 全屏态下往回拖保持隐藏（不泄露），直到拖过 COLLAPSE_AT 才整块恢复显示。杜绝拖动中途“慢慢显示”。
  const WL_EXPAND_AT = Math.round(innerWidth * 0.6);    // 拖到此宽度 → 吸附全屏（隐藏图表/盘口）
  const WL_COLLAPSE_AT = Math.round(innerWidth * 0.45); // 全屏态拖回此宽度以下 → 恢复显示
  document.querySelectorAll('.v-split').forEach(sp => {
    const target = document.getElementById(sp.dataset.target);
    const isWl = sp.dataset.dir === 'wl';
    const dir = isWl ? 1 : -1;                 // 自选股向右加宽，盘口向左加宽
    const minW = isWl ? 140 : 180;
    const maxW = isWl ? (innerWidth - 14) : 420;
    drag(sp, ev => {
      const start = +sp.dataset.startW || target.getBoundingClientRect().width;
      const startX = +sp.dataset.startX || ev.clientX;
      const w = clamp(start + (ev.clientX - startX) * dir, minW, maxW);
      if (isWl) {
        if (App.wlMode === 'hidden') {
          setWlMode('brief', Math.max(140, w));                             // 从隐藏态拖出 → 恢复简略
        } else if (App.wlExpanded) {
          if (w <= WL_COLLAPSE_AT) setWlExpanded(false, w);                 // 拖回常规上限以下 → 整块恢复显示
          else target.style.width = (Math.round(innerWidth) - 14) + 'px';   // 保持铺满，图表/盘口仍隐藏（不泄露）
        } else {
          if (w >= WL_EXPAND_AT) setWlExpanded(true);                       // 拖过阈值 → 吸附全屏（隐藏）
          else target.style.width = w + 'px';                               // 常规调节，图表/盘口始终正常显示
        }
      } else {
        target.style.width = w + 'px';
      }
      if (ChartMod && ChartMod.mode === 'trends') ChartMod.drawTrends();
    }, () => {
      if (ChartMod && ChartMod.mode === 'trends') ChartMod.drawTrends();
    });
    // pointerdown 时记录起点
    sp.addEventListener('pointerdown', e => {
      sp.dataset.startX = e.clientX;
      sp.dataset.startW = target.getBoundingClientRect().width;
    });
  });

  // 横向分隔条：调节底部面板高度（收起状态下往上拖会自动展开，并用相对位移避免跳变）
  const hs = document.getElementById('h-split');
  let dragStartY = 0, dragStartH = 0;
  hs.addEventListener('pointerdown', e => {
    dragStartY = e.clientY;
    dragStartH = bp.classList.contains('collapsed') ? 0 : Math.round(bp.getBoundingClientRect().height);
  });
  hs.addEventListener('dblclick', () => toggleBottomPanel());   // 双击 = 收起/展开
  drag(hs, ev => {
    const maxH = Math.round(innerHeight * 0.96);
    if (bp.classList.contains('collapsed')) {
      bp.classList.remove('collapsed');
      document.body.classList.remove('bottom-collapsed');
      document.getElementById('bottom-toggle').textContent = '收起 ▾';
    }
    const h = clamp(Math.round(dragStartH + (dragStartY - ev.clientY)), 100, maxH);
    bp.style.height = h + 'px';
    bottomSavedH = h;
  }, () => {
    Trade.drawEquity();
    if (ChartMod.mode === 'trends') ChartMod.drawTrends();
  });

  // 窗口缩放时同步重绘分时图与资金曲线
  window.addEventListener('resize', () => {
    if (ChartMod.mode === 'trends') ChartMod.drawTrends();
    if (!document.getElementById('panel-trade').classList.contains('hidden')) Trade.drawEquity();
  });

  // ===== 图表舞台 ↔ 所属板块涨幅榜：上下拖动，两块区域自动此消彼长 =====
  // 参考通达信的多区域布局：拖动横向分隔条时图表区与下方数据区同时重排，
  // 图表内部各窗格（主图 + 1~3 副图）与参数行也随容器高度自动调整。
  const area = document.getElementById('chart-area');
  const stage = document.getElementById('chart-stage');
  const boards = document.getElementById('stock-boards');
  const zs = document.getElementById('zone-split');
  const ZONE_DEFAULT = 0.26;          // 板块榜默认占可用高度 26%（图表区优先）
  const ZONE_MIN_BOARDS = 32;         // 板块榜可压到只剩标题，给图表区最大空间
  // 目标比例由用户操作设定并持久化；窗口/面板变化只是按同一目标重新分配，
  // 即使某次被上下限钳住，窗口恢复后仍能回到用户拖好的比例。
  App.zoneRatio = clamp(+saved.zone || ZONE_DEFAULT, 0.02, 0.80);

  const chartHeaders = area.querySelectorAll('#symbol-head, #chart-toolbar, #ind-param-bar, .stock-actions');
  const headsH = () => Array.from(chartHeaders).reduce((height, header) => height + header.offsetHeight, 0);
  // 可用高度 = 图表区总高 - 三行固定头 - 拖拽条（板块榜隐藏时拖拽条也隐藏）
  const zoneAvail = () => Math.max(0, area.clientHeight - headsH() -
    (zs.classList.contains('hidden') ? 0 : (zs.offsetHeight || 9)));
  // 图表区最小高度：既要给四个窗格留位置（主图56 + 副图3×20 + 分隔条 + x轴），
  // 也要在窗口较矮时自动收窄，保证板块榜不被挤没
  const zoneMinStage = avail => {
    const base = Math.min(230, Math.max(190, Math.round(avail * 0.5)));
    return Math.min(base, Math.max(120, avail - ZONE_MIN_BOARDS));
  };

  function zoneAfterResize() {
    try { if (typeof ChartMod !== 'undefined') ChartMod.stageResized(); } catch (e) {}
    try { if (typeof IndParams !== 'undefined') IndParams.syncPositions(); } catch (e) {}
  }

  function applyZone(ratio) {
    const hidden = boards.classList.contains('hidden');
    zs.classList.toggle('hidden', hidden);
    const avail = zoneAvail();
    if (!avail) return;
    if (hidden) {
      stage.style.height = avail + 'px';       // 板块榜隐藏 → 图表独占全部空间
      boards.style.height = '';
      zoneAfterResize();
      return;
    }
    const minStage = zoneMinStage(avail);
    const bh = clamp(Math.round(avail * clamp(ratio, 0.02, 0.8)),
      ZONE_MIN_BOARDS, Math.max(ZONE_MIN_BOARDS, avail - minStage));
    const sh = clamp(avail - bh, minStage, Math.max(minStage, avail - ZONE_MIN_BOARDS));
    stage.style.height = sh + 'px';
    boards.style.height = '';                  // flex:1 自动吃掉剩余高度 = 自动调节区域大小
    zoneAfterResize();                        // 注意：不回写 App.zoneRatio，保留用户的目标比例
  }

  // 供板块榜「展开 / 异步数据到位」时校正；传比例时更新目标并持久化
  window.syncZoneLayout = ratio => {
    if (ratio != null) App.zoneRatio = clamp(ratio, 0.02, 0.80);
    applyZone(App.zoneRatio);
    if (ratio != null) save();
  };

  let zStartY = 0, zStartH = 0;
  zs.addEventListener('pointerdown', e => {
    zStartY = e.clientY;
    zStartH = stage.getBoundingClientRect().height;
  });
  drag(zs, ev => {
    const avail = zoneAvail();
    if (!avail) return;
    const minStage = zoneMinStage(avail);
    const sh = clamp(Math.round(zStartH + (ev.clientY - zStartY)),
      minStage, Math.max(minStage, avail - ZONE_MIN_BOARDS));
    stage.style.height = sh + 'px';
    App.zoneRatio = (avail - sh) / avail;
    zoneAfterResize();
  }, () => { zoneAfterResize(); });

  // 双击 = 恢复默认比例（与指标窗格分隔条的双击复位互不干扰）
  zs.addEventListener('dblclick', () => {
    App.zoneRatio = ZONE_DEFAULT;
    applyZone(ZONE_DEFAULT);
    save();
  });

  // 窗口缩放 / 底部面板 / 左侧完全展开 导致图表区整体高度变化时，按已保存比例自动重新分配
  let zoneApplying = false;
  const zoneRelayout = () => {
    if (zoneApplying) return;
    zoneApplying = true;
    applyZone(App.zoneRatio);
    zoneApplying = false;
  };
  window.addEventListener('resize', zoneRelayout);
  if (window.ResizeObserver) {
    try { new ResizeObserver(zoneRelayout).observe(area); } catch (e) {}
  }
  // 异步行情 / 板块卡片分批次撑开布局，多个时间点兜底校正
  [0, 120, 400, 1200, 2600].forEach(ms => setTimeout(zoneRelayout, ms));
}

// ===== 底部面板页面控制（仅排行榜；选股/模拟交易已上移为顶部标签，板块模块已删除）=====
const PAGE_IDS = { rank: 'panel-rank' };

function showBottomPage(page) {
  document.querySelectorAll('#bottom-tabs button[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('#bottom-panel .panel-page').forEach(p => p.classList.add('hidden'));
  const el = document.getElementById(PAGE_IDS[page]);
  if (el) el.classList.remove('hidden');
  toggleBottomPanel(true);
}

function toggleBottomPanel(show) {
  const bp = document.getElementById('bottom-panel');
  const btn = document.getElementById('bottom-toggle');
  const want = show === undefined ? bp.classList.contains('collapsed') : !!show;
  if (!want) {
    // 收起前记下当前实际高度（内联样式兜底，>20px 才算有效，避免把 0 记下来）
    const h = Math.round(bp.getBoundingClientRect().height) || parseInt(bp.style.height) || 0;
    if (h > 20) bottomSavedH = h;
    bp.classList.add('collapsed');
    bp.style.height = '0px';
  } else {
    bp.classList.remove('collapsed');
    const maxH = Math.round(innerHeight * 0.96);
    bp.style.height = clamp(bottomSavedH, 100, maxH) + 'px';
  }
  btn.textContent = want ? '收起 ▾' : '展开 ▴';
  document.body.classList.toggle('bottom-collapsed', !want);
  try {
    const cfg = JSON.parse(localStorage.getItem('tdx_layout')) || {};
    cfg.bp = bottomSavedH;
    localStorage.setItem('tdx_layout', JSON.stringify(cfg));
  } catch (e) { /* 忽略 */ }
  // 尺寸变了：重绘依赖容器宽高的 Canvas
  requestAnimationFrame(() => {
    if (ChartMod.mode === 'trends') ChartMod.drawTrends();
    if (!document.getElementById('panel-trade').classList.contains('hidden')) Trade.drawEquity();
  });
}

// 完全展开 / 还原底部面板（一键铺满，图表区缩到最小）
function toggleBottomMax() {
  const bp = document.getElementById('bottom-panel');
  const btn = document.getElementById('bottom-toggle');
  const fullH = Math.round(innerHeight * 0.96);
  if (bp.classList.contains('collapsed')) {
    bp.classList.remove('collapsed');
    document.body.classList.remove('bottom-collapsed');
  }
  const cur = Math.round(bp.getBoundingClientRect().height) || parseInt(bp.style.height) || 0;
  if (cur >= fullH - 12) {
    // 已是全屏 → 还原到上次保存的高度（或默认）
    bp.style.height = clamp(bottomSavedH, 100, fullH) + 'px';
  } else {
    // 记下当前高度作为还原点，再铺满
    if (cur > 20) bottomSavedH = cur;
    bp.style.height = fullH + 'px';
  }
  btn.textContent = '收起 ▾';
  try {
    const cfg = JSON.parse(localStorage.getItem('tdx_layout')) || {};
    cfg.bp = bottomSavedH;
    localStorage.setItem('tdx_layout', JSON.stringify(cfg));
  } catch (e) { /* 忽略 */ }
  requestAnimationFrame(() => {
    if (ChartMod.mode === 'trends') ChartMod.drawTrends();
    if (!document.getElementById('panel-trade').classList.contains('hidden')) Trade.drawEquity();
  });
}

// 市场范围（与 #rank-scope 按钮 data-fs 一致）
const SCOPE = {
  all: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',
  sh: 'm:1+t:2,m:1+t:23',
  sz: 'm:0+t:6',
  cyb: 'm:0+t:80',
  kcb: 'm:1+t:23',
  bj: 'm:0+t:81+s:2048'
};

function openRank(fid, fs) {
  if (fs) {
    Panels.rankFs = fs;
    document.querySelectorAll('#rank-scope button[data-fs]').forEach(b => b.classList.toggle('active', b.dataset.fs === fs));
  }
  if (fid) {
    Panels.rankFid = fid;
    Panels.sortKey = fid;
    Panels.sortDir = -1;
    document.querySelectorAll('#rank-sort button[data-fid]').forEach(b => b.classList.toggle('active', b.dataset.fid === fid));
  }
  if (App.view === 'quote' && QuoteBoard.kind === 'rank') {
    QuoteBoard.loadQuoteRank();
    return;
  }
  // 排行榜作为底部面板的一个标签页（不透明、可拖动调节高度）
  showBottomPage('rank');
  Panels.loadRank();
}

// 排行榜上下键移动选中行，并联动右侧图表（通达信手感）
let rankSelTimer = null;
function moveRankSel(delta) {
  const rows = Array.from(document.querySelectorAll('#rank-table tbody tr[data-secid]'));
  if (!rows.length) return;
  if (document.getElementById('bottom-panel').classList.contains('collapsed')) toggleBottomPanel(true);
  showBottomPage('rank');
  App.rankSel = Math.max(0, Math.min(rows.length - 1, (App.rankSel || 0) + delta));
  rows.forEach((r, i) => r.classList.toggle('kb-sel', i === App.rankSel));
  const tr = rows[App.rankSel];
  if (tr.scrollIntoView) tr.scrollIntoView({ block: 'nearest' });
  clearTimeout(rankSelTimer);
  rankSelTimer = setTimeout(() => {
    if (tr.dataset.secid) App.selectSymbol(tr.dataset.secid, (tr.querySelector('.wl-name') || {}).textContent?.trim() || '');
  }, 120);
}

// 切换图表周期/模式（按钮与键盘精灵共用），同步按钮高亮
function switchChartMode(mode, klt) {
  ChartMod.minlineDate = null;       // 手动切周期即退出「历史某日分时」
  const bk = document.getElementById('minline-back');
  if (bk) bk.classList.add('hidden');
  document.querySelectorAll('#period-tabs button').forEach(b => {
    const on = mode === 'trends' ? b.dataset.mode === 'trends' : b.dataset.klt === klt;
    b.classList.toggle('active', !!on);
  });
  if (mode === 'trends') {
    ChartMod.showMode('trends');
    ChartMod.loadTrends();
  } else {
    ChartMod.showMode('kline', klt);
    ChartMod.loadKline();
  }
}

// ===== 键盘精灵：输入 60 + 回车打开排行榜，ESC 收起 =====
const Keypad = {
  buf: '',
  timer: null,
  CMDS: {
    '6': { label: '沪深A股 涨幅排名', run: () => openRank('f3', SCOPE.all) },
    '60': { label: '沪市 涨幅榜', run: () => openRank('f3', SCOPE.sh) },
    '00': { label: '深市 涨幅榜', run: () => openRank('f3', SCOPE.sz) },
    '30': { label: '创业板 涨幅榜', run: () => openRank('f3', SCOPE.cyb) },
    '68': { label: '科创板 涨幅榜', run: () => openRank('f3', SCOPE.kcb) },
    '92': { label: '北交所 涨幅榜', run: () => openRank('f3', SCOPE.bj) }
  },

  el() { return document.getElementById('keypad'); },
  show() { this.el().classList.remove('hidden'); },
  hide() { this.el().classList.add('hidden'); },
  clear() { this.buf = ''; this.hide(); },

  push(d) {
    if (this.buf.length >= 6) this.buf = '';
    this.buf += d;
    this.show();
    this.render();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.clear(), 6000);
  },

  hintFor(s) {
    if (/^\d{6}$/.test(s)) return '回车 → 打开该股票';
    const exact = this.CMDS[s];
    const longer = Object.keys(this.CMDS).filter(k => k !== s && k.startsWith(s));
    const tail = longer.slice(0, 3).map(k => `<b>${k}</b> ${this.CMDS[k].label}`).join(' · ');
    if (exact) return `回车 → ${exact.label}` + (tail ? `<br>${tail}` : '');
    if (tail) return tail;
    return '输入数字命令或 6 位股票代码';
  },

  render() {
    document.getElementById('keypad-text').textContent = this.buf;
    document.getElementById('keypad-hint').innerHTML = this.hintFor(this.buf);
  },

  async submit() {
    const s = this.buf;
    this.clear();
    if (!s) return;
    const cmd = this.CMDS[s];
    if (cmd) { cmd.run(); return; }
    if (/^\d{6}$/.test(s)) { await openByCode(s); return; }
  }
};

// 输入 6 位代码直接打开（含北交所换码自动修正）
async function openByCode(code) {
  try {
    const j = await API.search(code);
    if (j.code !== 0 || !j.list.length) return;
    const hit = j.list.find(x => x.code === code) || j.list[0];
    enterAnalysis(hit.secid, hit.name);
  } catch (e) { /* 忽略 */ }
}

// 按股票名称直接打开（用于板块「领涨股」这类只有名字没有 secid 的场景）
async function openByName(name) {
  if (!name || name === '--') return;
  try {
    const j = await API.search(name);
    if (j.code !== 0 || !j.list.length) return;
    const hit = j.list.find(x => x.name === name) || j.list[0];
    enterAnalysis(hit.secid, hit.name);
  } catch (e) { /* 忽略 */ }
}

// 通用：从被点击的元素向上找股票标识并打开 —— 覆盖排行榜/板块成分/自选/选股/搜索/领涨股/指数/成交记录 等任意位置
// 双击行为：第一时间进入「个股分析」并打开「分时图 + 成交量」（而非默认日K）
function openStockFromEl(el) {
  if (!el || !el.closest) return;
  if (el.closest('[data-x]')) return;            // 点的是自选股「×」删除按钮，忽略
  const sec = el.closest('[data-secid]');
  if (sec && sec.dataset.secid) {
    const nameCell = sec.querySelector('.wl-name');
    const name = sec.dataset.name || (nameCell && nameCell.textContent.trim()) || '';
    enterAnalysis(sec.dataset.secid, name, { trends: true });  // 双击 → 进个股分析 + 分时图
    return;
  }
  const lk = el.closest('[data-lstock]');
  if (lk && lk.dataset.lstock && lk.dataset.lstock !== '--') {
    openByName(lk.dataset.lstock);
  }
}

function initKeypad() {
  if (window.__keypadInited) return;   // 防止重复绑定导致按键被记两次
  window.__keypadInited = true;
  document.addEventListener('keydown', e => {
    if (document.getElementById('asset-analysis').open) return;
    if (!document.getElementById('trade-modal').classList.contains('hidden')) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    if (e.key === 'Escape') {
      if (Keypad.buf) { Keypad.clear(); e.preventDefault(); return; }
      // 右键菜单 / 搜索下拉 / 画线取值框 / 画线待落点 / 子面板弹窗 / 板块弹窗 / 调色板 打开时，
      // 交给各自注册的 ESC 处理器关闭，这里不抢
      if (document.querySelector(
        '#qb-menu:not(.hidden),#board-menu:not(.hidden),#search-list:not(.hidden),' +
        '#draw-point-editor:not(.hidden),#spd:not(.hidden),#board-dialog:not(.hidden),' +
        '#ipb-palette:not(.hidden),#draw-tools button[data-overlay].active')) return;
      // 历史某日分时：ESC 先退回 K 线
      if (ChartMod.exitMinline && ChartMod.exitMinline()) return;
      if (NavHistory.back()) return;   // 导航回退：回到上一步界面
      toggleBottomPanel(false);        // 无历史可退时维持原行为：收起底部面板
      return;
    }
    if (/^[0-9]$/.test(e.key)) { Keypad.push(e.key); e.preventDefault(); return; }
    if (e.key === 'Enter') {
      if (Keypad.buf) { Keypad.submit(); e.preventDefault(); }
      else if (document.getElementById('bottom-panel').classList.contains('collapsed')) toggleBottomPanel(true);
      return;
    }
    if (e.key === 'ArrowDown') { moveRankSel(1); e.preventDefault(); }
    if (e.key === 'ArrowUp') { moveRankSel(-1); e.preventDefault(); }
    if (e.key === 'Backspace' && Keypad.buf) { Keypad.buf = Keypad.buf.slice(0, -1); Keypad.buf ? Keypad.render() : Keypad.clear(); e.preventDefault(); }
  });
}

// ===== 初始化 =====
onTerminalReady(async () => {
  // 防重：DOMContentLoaded 若被重复触发，事件监听会绑两次（点一下＝执行两下，表现为“点了没反应”）
  if (window.__tdxInited) return;
  window.__tdxInited = true;

  // 初始化步骤隔离：任何一步出错都显示到错误条并继续，绝不中断后续的事件绑定
  // （否则某一步抛错会让画线工具、搜索、底部面板等全部绑不上，表现为“点了没反应”）
  const _banner = document.getElementById('err-banner');
  function safe(label, fn) {
    try { fn(); } catch (e) {
      console.error('[init:' + label + ']', e);
      if (_banner) {
        _banner.textContent = '⚠ 初始化[' + label + ']失败: ' + (e && e.message || e) +
          '（已跳过，其余功能不受影响）';
      }
    }
  }
  function safeAsync(label, fn) {
    try { Promise.resolve(fn()).catch(e => safe(label, () => { throw e; })); } catch (e) { safe(label, () => { throw e; }); }
  }

  // 图表库缺失时不中止整个初始化，只提示并跳过 K 线功能
  let chartOk = true;
  if (!window.klinecharts) {
    chartOk = false;
    const b = document.getElementById('err-banner');
    if (b) b.textContent = '⚠ 图表库 klinecharts 加载失败，K 线功能不可用（其余功能正常）';
  } else {
    safe('图表初始化', () => { ChartMod.init(); });
    if (!ChartMod.chart) chartOk = false;
  }
  safe('模式初始化', () => ChartMod.showMode('kline', '101'));
  safe('持仓加载', () => Trade.load());
  let authenticated = false;
  try {
    authenticated = await UserMod.init();
  } catch (e) {
    console.error('[init:用户模块]', e);
  }
  if (!authenticated) {
    if (isLoginRoute()) {
      setView('user');
      setUserPage('login');
    } else {
      requireLogin();
    }
    document.dispatchEvent(new CustomEvent('panpanle:auth-ready', { detail: false }));
    return;
  }
  document.dispatchEvent(new CustomEvent('panpanle:auth-ready', { detail: true }));

  // 初始板块：首次（无 tdx_boards 且无旧 tdx_watchlist）填充默认「自选股」
  safe('自选股初始化', () => App.ensureBoards());

  // 默认进入「行情报价」主界面；?secid=... 深链则直开个股分析
  safe('视图初始化', () => setView(location.pathname.split('/')[1] === 'market' ? 'market' : 'quote'));
  safe('深链/预载', () => {
    const q = new URLSearchParams(location.search);
    const route = location.pathname.split('/')[1];
    if (route === 'community' || route === 'returns') {
      setView('user');
      NavHistory.push();
      setUserPage(route);
      return;
    }
    const qSecid = q.get('secid');
    if (qSecid && /^\d{1,2}\.\d{6}$/.test(qSecid)) {
      enterAnalysis(qSecid, q.get('name') || '');
    } else {
      // 预载上证指数，保证首次进入「个股分析」即有数据（停留在行情报价）
      App.selectSymbol('1.000001', '上证指数');
      if (q.get('view') === 'offline' || route === 'data-center') setView('offline');
      if (q.get('view') === 'hist' || route === 'history') setView('hist');
      if (q.get('view') === 'analysis') {
        NavHistory.push();
        setWlExpanded(true);
        setView('analysis');
      }
      if (q.get('view') === 'user' || route === 'account') {
        setView('user');
        const panel = q.get('panel');
        if (!route && panel === 'profile') {
          location.replace('/account/?panel=profile');
          return;
        }
        if (Object.hasOwn(USER_PANELS, panel)) setUserPage(panel);
        else if (!UserMod.token()) setUserPage('login');
      }
    }
  });
  safe('自选分组', () => App.initWlGroups());
  safe('自选渲染', () => App.renderWatchlist());
  safe('指数渲染', () => App.renderIndices());
  safe('排行榜', () => Panels.loadRank());
  safe('持仓刷新', () => Trade.refreshPrices());
  // typeof 检查也必须在 safe 内：若 quoteboard.js 顶层执行曾抛错，const 绑定处于 TDZ，
  // typeof 会抛 ReferenceError，写在外面照样会杀死后续所有初始化（画线绑定全部失效）
  safe('快照预热', () => { if (typeof QuoteBoard !== 'undefined') QuoteBoard.init(); });
  safe('板块初始化', () => { if (typeof WlBoards !== 'undefined') WlBoards.init(); });

  // 轮询：指数 15s，摘要/盘口/逐笔 5s，持仓 10s，自选股 5s
  setInterval(() => App.renderIndices(), 15000);
  setInterval(() => {
    if (!document.hidden) {
      App.boardsSync.refresh();
      App.renderWatchlist();
    }
  }, 5000);
  setInterval(() => {
    if (App.view !== 'analysis' || document.hidden) return;
    App.renderSymbolHead();
    App.refreshOrderbook();
    App.refreshDetails();
  }, 5000);
  setInterval(() => {
    // 正在查看「某历史交易日的分时」时不刷新（loadTrends 会清掉 minlineDate 覆盖成实时分时）
    if (App.view === 'analysis' && !document.hidden && ChartMod.mode === 'trends' && !ChartMod.minlineDate) ChartMod.loadTrends();
    Trade.refreshPrices();
  }, 10000);
  // 排行榜 30s 自动刷新（面板隐藏或不在分析页时不刷，避免无谓请求）
  setInterval(() => {
    const p = document.getElementById('panel-rank');
    if (App.view === 'analysis' && p && !p.classList.contains('hidden')) Panels.loadRank();
  }, 30000);

    // 所属板块涨幅榜：每 15s 刷新（行情报价主界面 / 左侧全屏隐藏图表时不刷）
    setInterval(() => {
      if (App.view !== 'quote' && !document.body.classList.contains('wl-expanded')) App.renderStockBoards();
    }, 15000);

  // 周期切换
  document.querySelectorAll('#period-tabs button').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.mode === 'trends') switchChartMode('trends');
      else switchChartMode('kline', btn.dataset.klt);
    });
  });

  // ===== 画线工具：按钮高亮 + 逐点精确值 =====
  // klinecharts 绘制时会把每个锚点的价格写在 instance.points[i].value。
  // 用户每确定一个点，这里弹出小输入框把该值改成指定的两位小数，
  // 再调用 overrideOverlay({ id, styles: {} }) 触发重绘。
  // 注意：不能用 overrideOverlay({ points }) —— setPoints 会重置 currentStep，打断正在进行的绘制。
  const drawTip = document.getElementById('draw-tip');
  const dpe = document.getElementById('draw-point-editor');
  const dpeTitle = document.getElementById('dpe-title');
  const dpeValue = document.getElementById('dpe-value');
  const dpeMsg = document.getElementById('dpe-msg');
  const dpeOk = document.getElementById('dpe-ok');
  const dpeSkip = document.getElementById('dpe-skip');
  const preciseBox = document.getElementById('draw-precise');

  let activeDrawBtn = null;     // 当前选中的工具按钮
  let activeDrawId = null;      // createOverlay 返回的是 id 字符串，不是实例对象
  let lastStep = null;          // 上一次观察到的 instance.currentStep
  let editorCtx = null;         // { id, index, mouseValue, final, tool }
  let preciseLog = [];          // 本次绘制各点用户设定的精确值
  let lastPointer = { x: 0, y: 0 };
  let preciseOn = true;
  let tipTimer = null;

  try { preciseOn = localStorage.getItem('tdx_draw_precise') !== '0'; } catch (e) {}
  if (preciseBox) {
    preciseBox.checked = preciseOn;
    preciseBox.addEventListener('change', () => {
      preciseOn = preciseBox.checked;
      try { localStorage.setItem('tdx_draw_precise', preciseOn ? '1' : '0'); } catch (e) {}
      if (!preciseOn && editorCtx) skipPointValue();
    });
  }

  // ===== 画笔样式：颜色 / 线型 / 粗细，作用于新画的线，随画线一起按类型存档 =====
  const dsSwatches = document.getElementById('ds-swatches');
  const dsCustom = document.getElementById('ds-custom-color');
  const dsLstyle = document.getElementById('ds-lstyle');
  const dsWidth = document.getElementById('ds-width');
  const CLEAR_TYPES = { segment: '线段', priceLine: '水平线', fibonacciLine: '斐波那契' };

  let brush = { color: '#3b82f6', style: 'solid', size: 1 };
  try {
    const b = JSON.parse(localStorage.getItem('tdx_draw_brush') || '{}');
    if (b && Number.isFinite(+b.size)) {
      brush = { color: String(b.color || brush.color), style: b.style === 'dashed' ? 'dashed' : 'solid', size: clamp(+b.size, 1, 4) };
    }
  } catch (e) {}

  // klinecharts 10 覆盖物线条样式：{ line: { color, style: 'solid'|'dashed', size } }
  const brushStyles = () => ({ line: { color: brush.color, style: brush.style, size: brush.size } });
  const saveBrush = () => { try { localStorage.setItem('tdx_draw_brush', JSON.stringify(brush)); } catch (e) {} };

  // 把画笔状态刷到控件上（色板高亮 / 自定义色 / 下拉）
  const syncBrushUI = () => {
    if (dsSwatches) dsSwatches.querySelectorAll('.ds-color').forEach(b =>
      b.classList.toggle('active', b.dataset.c.toLowerCase() === brush.color.toLowerCase()));
    if (dsCustom) dsCustom.value = brush.color;
    if (dsLstyle) dsLstyle.value = brush.style;
    if (dsWidth) dsWidth.value = String(brush.size);
  };
  const setBrush = (patch) => {
    brush = Object.assign({}, brush, patch);
    saveBrush(); syncBrushUI();
    // 正在绘制中：把新样式实时套到当前未完成的画线上
    if (activeDrawId && ChartMod.chart) {
      try { ChartMod.chart.overrideOverlay({ id: activeDrawId, styles: brushStyles() }); } catch (e) {}
    }
  };
  if (dsSwatches) dsSwatches.querySelectorAll('.ds-color').forEach(b =>
    b.addEventListener('click', () => setBrush({ color: b.dataset.c })));
  if (dsCustom) dsCustom.addEventListener('input', () => setBrush({ color: dsCustom.value }));
  if (dsLstyle) dsLstyle.addEventListener('change', () => setBrush({ style: dsLstyle.value }));
  if (dsWidth) dsWidth.addEventListener('change', () => setBrush({ size: +dsWidth.value }));
  syncBrushUI();

  const drawingInstance = () => {
    if (!activeDrawId || !ChartMod.chart) return null;
    try { return ChartMod.chart.getOverlayById(activeDrawId) || null; } catch (e) { return null; }
  };
  const setDrawTip = (text, ms) => {
    if (!drawTip) return;
    clearTimeout(tipTimer);
    if (text) { drawTip.textContent = text; drawTip.classList.remove('hidden'); }
    else { drawTip.textContent = ''; drawTip.classList.add('hidden'); }
    if (text && ms) tipTimer = setTimeout(() => setDrawTip(''), ms);
  };
  const clearDrawState = () => {
    if (activeDrawBtn) activeDrawBtn.classList.remove('active');
    activeDrawBtn = null; activeDrawId = null; lastStep = null;
    if (!editorCtx) setDrawTip('');
  };
  const closePointEditor = () => {
    editorCtx = null;
    if (dpe) dpe.classList.add('hidden');
    if (dpeMsg) dpeMsg.textContent = '';
  };
  // 只取消「尚未画完」的实例，已完成的图形保留
  // removeOverlay 必须传字符串 id（库内部只对字符串自动包装成 {id}）
  const cancelDrawing = () => {
    const inst = drawingInstance();
    if (inst && activeDrawId && chartOk && ChartMod.chart) {
      try {
        if (typeof inst.isDrawing === 'function' && inst.isDrawing())
          ChartMod.chart.removeOverlay(activeDrawId);
      } catch (e) {}
    }
    closePointEditor();
    clearDrawState();
  };

  const openPointEditor = (id, index, mouseValue, isFinal, tool) => {
    if (!dpe) return;
    editorCtx = { id, index, mouseValue, isFinal, tool };
    // priceLine 是单点水平价格线，一次点击即可确定价格
    const horizontal = tool.indexOf('水平线') >= 0;
    dpeTitle.textContent = horizontal ? '水平线价格' : (index === 0 ? '起点值' : '终点值');
    dpeValue.value = Number.isFinite(mouseValue) ? mouseValue.toFixed(2) : '';
    dpeMsg.textContent = '';
    dpe.classList.remove('hidden');
    // 浮在刚点击的位置旁边，越界时自动翻到另一侧
    const w = dpe.offsetWidth || 206, h = dpe.offsetHeight || 94;
    let x = lastPointer.x + 14, y = lastPointer.y + 12;
    if (x + w > window.innerWidth - 8) x = lastPointer.x - w - 14;
    if (y + h > window.innerHeight - 8) y = lastPointer.y - h - 12;
    dpe.style.left = Math.max(8, x) + 'px';
    dpe.style.top = Math.max(8, y) + 'px';
    setDrawTip((horizontal ? '水平线价格' : (index === 0 ? '起点' : '终点')) +
      ' · 输入两位小数后回车（Esc / 「鼠标值」跳过）');
    dpeValue.focus(); dpeValue.select();
  };

  // 绘制完成后，把用户设定的值挂成价格轴上的黄底标签（锁定的独立图形，随「清除」一起移除）
  const createPreciseTags = (id, values) => {
    const chart = ChartMod.chart;
    if (!chart) return;
    let inst = null;
    try { inst = chart.getOverlayById(id); } catch (e) {}
    if (!inst || !inst.points) return;
    values.forEach((v, i) => {
      if (v == null) return;
      const p = inst.points[i];
      if (!p) return;
      try {
        chart.createOverlay({
          name: 'preciseTag', lock: true,
          points: [{ timestamp: p.timestamp, dataIndex: p.dataIndex, value: v }],
          ...ChartMod.rcEvents()
        }, inst.paneId);
      } catch (e) {}
    });
  };

  // 主图当前可视价格区间：输入值落在范围外时线可能画到可视区外，需要明确提示
  const visiblePriceRange = () => {
    try {
      const c = ChartMod.chart, list = c && c.getDataList && c.getDataList();
      if (!list || !list.length) return null;
      const vr = (c.getVisibleRange && c.getVisibleRange()) || {};
      const f = Math.max(0, Math.floor(Number(vr.from) || 0));
      const t = Math.min(list.length - 1, Math.ceil(Number(vr.to) || list.length - 1));
      let lo = Infinity, hi = -Infinity;
      for (let i = f; i <= t; i++) {
        const d = list[i]; if (!d) continue;
        if (Number.isFinite(d.low)) lo = Math.min(lo, d.low);
        if (Number.isFinite(d.high)) hi = Math.max(hi, d.high);
      }
      return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : null;
    } catch (e) { return null; }
  };

  const finishPoint = (ctx, v) => {
    if (ctx.isFinal) {
      const parts = preciseLog.filter(x => x != null).map(x => x.toFixed(2));
      clearDrawState();
      if (parts.length) {
        let pane = null;
        try { const i = ChartMod.chart.getOverlayById(ctx.id); pane = i && i.paneId; } catch (e) {}
        const pr = pane === 'candle_pane' ? visiblePriceRange() : null;
        const outside = !!pr && preciseLog.some(x => x != null && (x < pr.lo || x > pr.hi));
        setDrawTip(ctx.tool + ' ' + parts.join(' → ') +
          (outside ? ' 已绘制 · 超出当前价格区间，图上可能不可见' : ' 已绘制（可用「清除」移除）'),
          outside ? 5500 : 4200);
        // priceLine 自带两位小数数值标签，不必再挂 preciseTag；其余工具延后到库完成绘制再挂
        if (ctx.tool.indexOf('水平线') < 0)
          setTimeout(() => createPreciseTags(ctx.id, preciseLog.slice()), 80);
      }
    } else {
      setDrawTip((ctx.index === 0 ? '起点 ' : '终点 ') +
        (v != null ? v.toFixed(2) : '鼠标值') + ' 已设定 · 继续点下一个点', 2600);
    }
  };

  const applyPointValue = () => {
    if (!editorCtx) return;
    const ctx = editorCtx;
    const raw = dpeValue.value.trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n)) {
      dpeMsg.textContent = '请输入有效数值，如 5.20';
      dpeValue.focus(); return;
    }
    const v = Math.round(n * 100) / 100;   // 统一成两位小数：5.2→5.20，5.236→5.24
    const chart = ChartMod.chart;
    let inst = null;
    try { inst = chart && chart.getOverlayById(ctx.id); } catch (e) {}
    if (inst && inst.points && inst.points[ctx.index]) {
      inst.points[ctx.index].value = v;   // 直接改锚点价格，不触碰 currentStep
      try { chart.overrideOverlay({ id: ctx.id, styles: {} }); } catch (e) {}
      preciseLog[ctx.index] = v;
    }
    dpeValue.value = v.toFixed(2);
    closePointEditor();
    finishPoint(ctx, v);
  };

  const skipPointValue = () => {
    if (!editorCtx) return;
    const ctx = editorCtx;
    closePointEditor();
    // 与「确定」走同一条重绘路径，保证绘制进度一致（否则库还会多等一次点击）
    try {
      const chart = ChartMod.chart;
      if (chart) chart.overrideOverlay({ id: ctx.id, styles: {} });
    } catch (e) {}
    finishPoint(ctx, null);
  };

  // 库的绘制事件被内部吞掉，用轮询观察 currentStep：
  // totalStep:3 的模板点击后 1→2（起点确认）、2→-1（终点确认 / 绘制完成）。
  const monitorDrawing = () => {
    if (!activeDrawId || editorCtx) return;
    const inst = drawingInstance();
    if (!inst) { clearDrawState(); return; }
    const s = inst.currentStep;
    if (lastStep !== null && s !== lastStep) {
      const idx = lastStep - 1;
      const p = inst.points && inst.points[idx];
      lastStep = s;
      if (preciseOn && idx >= 0 && idx <= 1 && p && Number.isFinite(+p.value)) {
        openPointEditor(activeDrawId, idx, +p.value, s === -1,
          activeDrawBtn ? activeDrawBtn.textContent.trim() : '画线');
        return;
      }
      if (s === -1) { clearDrawState(); return; }
    }
    lastStep = s;
    if (s === -1) clearDrawState();
  };
  setInterval(monitorDrawing, 60);

  // 记录最后一次点击位置（编辑器自身除外），用于把输入框浮在锚点旁边；
  // 若用户在编辑器外按下鼠标且已改了数值，自动提交后再让这次点击继续作用于图表。
  document.addEventListener('pointerdown', e => {
    if (e.target && e.target.closest && e.target.closest('#draw-point-editor')) return;
    lastPointer = { x: e.clientX, y: e.clientY };
    if (!editorCtx) return;
    const raw = dpeValue.value.trim();
    const n = Number(raw);
    const changed = raw !== '' && Number.isFinite(n) &&
      Math.round(n * 100) !== Math.round(editorCtx.mouseValue * 100);
    if (changed) applyPointValue();
    else skipPointValue();
  }, true);

  // 画线工具统一走 document 级委托（见文件顶部兜底委托），这里注册真正的处理函数：
  // 初始化流程无论在哪一步被打断，只要执行到这里画线就恢复可用；若没执行到这里，
  // 顶部的兜底委托会把中断信息亮在错误条上，而不是静默无反应
  window.__drawToolClick = (btn) => {
      // 提示一律用页内 tip：浏览器「禁止更多对话框」会静默掉 alert，导致点了没反应
      if (!chartOk || !ChartMod.chart) { setDrawTip('图表库未加载，画线不可用', 3000); return; }
      if (ChartMod.mode !== 'kline') {
        setDrawTip('当前是分时图：请先点上方「日K」切回 K 线再画线（画线存档会在切回日K后恢复）', 4500);
        return;
      }
      if (activeDrawBtn === btn) { cancelDrawing(); return; }   // 再点一次 = 取消
      cancelDrawing();
      const name = btn.dataset.overlay;
      const K = window.klinecharts;
      // 库对未知模板是「静默忽略」，这里主动拦截并给出明确反馈
      if (K && typeof K.getSupportedOverlays === 'function' &&
          !K.getSupportedOverlays().includes(name)) {
        setDrawTip('该画线工具未注册：' + name, 3000); return;
      }
      let id;
      // 创建时带上当前画笔样式（颜色/线型/粗细）+ 右键回调（右键点中线条时记录实例，
      // 由图表右键菜单提供「删除该线条」，同时阻止库默认的静默删除）
      try { id = ChartMod.chart.createOverlay({ name, styles: brushStyles(), ...ChartMod.rcEvents() }); }
      catch (e) { console.error(e); setDrawTip('画线工具启动失败：' + e.message, 4000); return; }
      if (!id) { setDrawTip('该画线工具未注册：' + name, 3000); return; }
      activeDrawId = id; activeDrawBtn = btn;
      preciseLog = [];
      const inst = drawingInstance();
      lastStep = inst ? inst.currentStep : 1;
      btn.classList.add('active');
      setDrawTip(btn.textContent.trim() + (preciseOn
        ? ' · 点起点/终点后输入精确值（两位小数）'
        : ' · 点起点 → 点终点 → 点第三下或双击完成（Esc / 再点按钮取消）'));
  };
  document.getElementById('overlay-clear').addEventListener('click', () => {
    if (chartOk && ChartMod.chart) {
      const scope = (document.getElementById('overlay-clear-scope') || {}).value || 'all';
      if (scope === 'all') {
        ChartMod.chart.removeOverlay();
        // 同步删除该股的画线存档，否则切换个股回来画线会重新出现
        if (ChartMod.forgetDrawings) ChartMod.forgetDrawings(ChartMod.secid);
        cancelDrawing();
        setDrawTip('已清除全部画线', 1800);
      } else if (ChartMod.clearOverlaysByType) {
        ChartMod.clearOverlaysByType(scope);
        setDrawTip('已清除「' + (CLEAR_TYPES[scope] || scope) + '」画线（含存档）', 1800);
      }
    } else {
      cancelDrawing();
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (editorCtx) { skipPointValue(); return; }
    if (activeDrawBtn) cancelDrawing();
  });

  if (dpe) {
    dpeOk.addEventListener('click', applyPointValue);
    dpeSkip.addEventListener('click', skipPointValue);
    dpeValue.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); applyPointValue(); }
      else if (e.key === 'Escape') { e.preventDefault(); skipPointValue(); }
    });
    // 阻止浮层上的点击冒泡到图表，避免被误认为下一个锚点
    dpe.addEventListener('pointerdown', e => e.stopPropagation());
  }

  // 搜索（防抖）
  document.getElementById('search-input').addEventListener('input', e => {
    clearTimeout(App.searchTimer);
    App.searchTimer = setTimeout(() => App.doSearch(e.target.value), 300);
  });
  // 防浏览器把保存的登录账号自动填进搜索/选股输入框：
  // 1) 这些输入框初始带 readonly，浏览器不会自动填充 readonly 字段，真正聚焦时才移除；
  // 2) 页面加载完成后再清一次（浏览器 autofill 通常发生在加载后短时间内）。
  document.querySelectorAll('input[data-guard]').forEach(inp => {
    inp.addEventListener('focus', () => inp.removeAttribute('readonly'));
  });
  window.addEventListener('load', () => {
    setTimeout(() => {
      document.querySelectorAll('input[data-guard]').forEach(inp => { inp.value = ''; });
    }, 800);
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.search-wrap')) document.getElementById('search-list').classList.add('hidden');
  });

  // 底部标签页（现仅剩排行榜）
  document.querySelectorAll('#bottom-tabs button[data-page]').forEach(btn => {
    btn.addEventListener('click', () => showBottomPage(btn.dataset.page));
  });
  document.getElementById('bottom-toggle').addEventListener('click', () => toggleBottomPanel());
  document.getElementById('bottom-max').addEventListener('click', () => toggleBottomMax());
  // 三态显示按钮（隐藏 / 简略 / 展开）
  document.getElementById('wl-btn-a').addEventListener('click', () => App.wlModeA());
  document.getElementById('wl-btn-b').addEventListener('click', () => App.wlModeB());

  // 用户模块子页「‹ 返回」按钮：回到账户总览
  document.getElementById('user-back-btn').addEventListener('click', () => {
    if (userPage === 'community') {
      const params = new URLSearchParams(location.search);
      const previous = document.referrer ? new URL(document.referrer) : null;
      const secid = params.get('secid');
      if (previous?.origin === location.origin && previous.pathname === '/terminal/' && previous.searchParams.has('region')) {
        location.assign(previous.pathname + previous.search);
        return;
      }
      if (secid && /^\d{1,2}\.\d{6}$/.test(secid)) {
        location.assign('/terminal/?secid=' + encodeURIComponent(secid));
        return;
      }
      const scope = params.get('scope');
      const key = params.get('key');
      if ((scope === 'industry' || scope === 'region') && key) {
        location.assign('/terminal/?' + new URLSearchParams({ sector: key, sectorType: scope, name: params.get('name') || key }));
        return;
      }
      if (previous?.origin === location.origin && previous.pathname === '/market/') {
        location.assign('/market/' + previous.search);
        return;
      }
    }
    if (userPage === 'login') {
      const destination = accountReturnUrl();
      if (destination) {
        if (document.referrer === destination) history.back();
        else location.replace(destination);
        return;
      }
      if (NavHistory.back()) return;
    }
    if (userPage !== 'community' && userPage !== 'returns') NavHistory.push();
    setUserPage('account');
  });

  // 排行榜市场范围
  document.querySelectorAll('#rank-scope button[data-fs]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#rank-scope button[data-fs]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      openRank(null, btn.dataset.fs);
    });
  });

  // 排行榜切换（榜单标签 = 服务端排序，与表头排序联动）
  document.querySelectorAll('#rank-sort button[data-fid]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#rank-sort button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      openRank(btn.dataset.fid);
    });
  });
  setInterval(() => {
    const bp = document.getElementById('bottom-panel');
    if (bp.classList.contains('collapsed')) return;
    if (!document.getElementById('panel-rank').classList.contains('hidden')) Panels.loadRank();
  }, 20000);

  // 选股
  document.getElementById('screener-run').addEventListener('click', () => Panels.runScreener());

  // ===== 模拟交易弹窗（实盘规则：涨跌停 / T+1 / 手续费 / 盘口五档撮合） =====
  let modalSide = 'B';
  let modalBook = null;   // 盘口快照 {asks, bids, preClose}
  let modalSubmitting = false;
  let activeReorder = null; // 重新委托：原委托 {id, price, shares}，提交新单时先撤旧单
  let modalCloseTimer;
  let modalRequest = 0;
  const modal = document.getElementById('trade-modal');
  const codeForm = document.getElementById('modal-code-row');
  const priceInput = document.getElementById('modal-price');
  const sharesInput = document.getElementById('modal-shares');
  const confirmBtn = document.getElementById('modal-confirm');
  const limits = document.getElementById('modal-limits');
  const bookBox = document.getElementById('modal-book');
  let priceEdited = false;
  const dialog = modal.querySelector('.modal-box');
  let previousFocus;
  const closeOrder = () => {
    clearTimeout(modalCloseTimer);
    ++modalRequest;
    activeReorder = null;
    modal.classList.add('hidden');
    previousFocus?.focus({ preventScroll: true });
  };
  const codeInput = document.getElementById('modal-code');
  const codeList = document.getElementById('modal-code-list');
  let codeRequest = 0;
  let codeTimer;
  function showMsg(text, ok) {
    const el = document.getElementById('modal-msg');
    el.textContent = text;
    el.className = 'modal-msg ' + (ok ? 'ok' : 'err');
  }
  // 五档盘口渲染：卖5→卖1 在上、买1→买5 在下（量单位：手）
  function renderModalBook() {
    if (!modalBook) return;
    const d = modalBook;
    const lv = (arr) => arr.filter(x => x && x[0] != null && x[0] !== '-' && +x[0] > 0);
    const asks = lv([[d.f31, d.f32, '卖5'], [d.f33, d.f34, '卖4'], [d.f35, d.f36, '卖3'], [d.f37, d.f38, '卖2'], [d.f39, d.f40, '卖1']]);
    const bids = lv([[d.f19, d.f20, '买1'], [d.f17, d.f18, '买2'], [d.f15, d.f16, '买3'], [d.f13, d.f14, '买4'], [d.f11, d.f12, '买5']]);
    const row = (label, p, v, side) => {
      const base = +p - +d.f60;
      return `<div class="mb-row"><span class="l">${label}</span><span class="m num ${cls(base)}">${fmtNum(p)}</span><span class="r num ${side}">${fmtVol(v)}</span></div>`;
    };
    bookBox.innerHTML = (asks.length || bids.length)
      ? asks.map(a => row(a[2], a[0], a[1], 'up')).join('')
        + `<div class="mb-row last"><span class="l">现价</span><span class="m num">${fmtNum(d.f43)}</span><span class="r num">昨收 ${fmtNum(d.f60)}</span></div>`
        + bids.map(b => row(b[2], b[0], b[1], 'down')).join('')
      : '<div class="mb-empty">盘口暂无数据（按最新价撮合）</div>';
  }
  async function loadModalPrices(secid, name, side, request) {
    const current = () => request === modalRequest && !modal.classList.contains('hidden');
    const timed = () => ({ signal: AbortSignal.timeout(15000) });
    if (limits.contains(document.activeElement)) dialog.focus({ preventScroll: true });
    limits.textContent = '正在核对涨跌停…';
    const bookResult = await API.orderbook(secid, timed()).catch(() => null);
    if (!current()) return;
    const book = bookResult?.code === 0 ? bookResult.data : null;
    let limit = Trade.limitRange(secid, name, book?.f60);
    let price = side === 'B' ? Number(book?.f39) : Number(book?.f19);
    if (!(price > 0)) price = Number(book?.f43);
    if (book) {
      modalBook = book;
      renderModalBook();
    } else {
      bookBox.textContent = '盘口暂不可用';
    }
    if (!limit) {
      const result = await API.quote(secid, timed()).catch(() => null);
      if (!current()) return;
      const quote = result?.code === 0 ? result.data : null;
      limit = Trade.limitRange(secid, name, quote?.f60);
      if (limit) {
        modalBook = { ...book, f60: quote.f60 };
        if (book) renderModalBook();
      }
      if (!(price > 0)) price = Number(quote?.f43);
    }
    if (Number.isFinite(price) && price > 0 && !activeReorder && !priceEdited) priceInput.value = price;
    updateModalAmount();
    if (!limit) {
      App.showStockRetry(limits, '暂时无法核对涨跌停', '重试涨跌停', () => loadModalPrices(secid, name, side, request));
      return;
    }
    limits.textContent = `上限 ${limit.up.toFixed(2)} / 下限 ${limit.down.toFixed(2)}（±${Math.round(limit.pct * 100)}%）`;
    confirmBtn.disabled = false;
  }
  function openModal(side, reorder, stock) {
    if (!modal.classList.contains('hidden') && modalSubmitting) return;
    if (!UserMod.isLogin() || !Trade.canEdit()) {
      UserMod.toast('请登录并等待模拟盘存档加载');
      return;
    }
    const holdingChoices = side === 'S' && !reorder && !stock
      ? Object.entries(Trade.state.positions).filter(([id]) => !App.isIndexSecid(id) && Trade.sellable(id) > 0)
      : [];
    if (side === 'S' && !reorder && !stock && !holdingChoices.length) {
      UserMod.toast('当前没有可卖持仓');
      return;
    }
    if (holdingChoices.length === 1) {
      const [id, position] = holdingChoices[0];
      stock = { secid: id, name: position.name };
    }
    const secid = reorder?.secid || stock?.secid || App.secid;
    const pickStock = holdingChoices.length > 1 || (side === 'B' && !reorder && !stock && (!secid || App.isIndexSecid(secid)));
    if (!pickStock && (!secid || App.isIndexSecid(secid))) {
      UserMod.toast('指数不支持模拟委托，请先选择个股');
      return;
    }
    clearTimeout(modalCloseTimer);
    const request = ++modalRequest;
    const name = pickStock ? '' : reorder?.name || stock?.name || ChartMod.symbolName || secid.split('.')[1];
    clearTimeout(codeTimer);
    ++codeRequest;
    const fromStockChoice = codeList.contains(document.activeElement);
    codeForm.classList.toggle('hidden', side !== 'B' || !!reorder);
    codeList.classList.add('hidden');
    codeList.replaceChildren();
    codeInput.value = '';
    priceEdited = false;
    priceInput.value = reorder?.price ?? '';
    sharesInput.value = reorder?.shares ?? 100;
    priceInput.disabled = sharesInput.disabled = pickStock;
    modalSide = side;
    modalBook = null;
    modalSubmitting = false;
    activeReorder = reorder || null;
    document.getElementById('modal-title').textContent = side === 'B' ? '买入' : '卖出';
    confirmBtn.disabled = true;
    confirmBtn.textContent = '确认' + (side === 'B' ? '买入' : '卖出');
    confirmBtn.className = 'trade-btn ' + (side === 'B' ? 'buy' : 'sell');
    document.getElementById('modal-symbol').textContent = pickStock ? '请选择股票' : `${name} (${secid.split('.')[1]})`;
    modal.dataset.secid = pickStock ? '' : secid;
    modal.dataset.name = name;
    showMsg('', true);
    document.getElementById('modal-msg').classList.add('hidden');
    // 交易时段 / 涨跌停 / 盘口五档 / 默认价（买入=卖一价、卖出=买一价，与实盘下单界面一致）
    document.getElementById('modal-session').textContent = Trade.sessionNote();
    document.getElementById('modal-session').className = Trade.isTradeTime() ? 'num up' : 'num down';
    limits.textContent = '--';
    bookBox.textContent = pickStock ? '选择股票后显示盘口' : '盘口加载中…';
    updateModalAmount();
    if (modal.classList.contains('hidden')) {
      previousFocus = document.activeElement;
      modal.classList.remove('hidden');
      (pickStock && side === 'B' ? codeInput : dialog).focus({ preventScroll: true });
    } else if (fromStockChoice && !pickStock) {
      priceInput.focus();
    }
    if (holdingChoices.length > 1) {
      for (const [id, position] of holdingChoices) {
        const option = document.createElement('button');
        option.type = 'button';
        option.textContent = position.name + ' ' + id.split('.')[1] + ' · 可卖 ' + Trade.sellable(id) + ' 股';
        option.addEventListener('click', () => void openModal('S', null, { secid: id, name: position.name }));
        codeList.append(option);
      }
      codeList.classList.remove('hidden');
      codeList.firstElementChild.focus();
    }
    if (pickStock) return;
    void loadModalPrices(secid, name, side, request);
  }
  function updateModalAmount() {
    const p = +priceInput.value || 0;
    const s = +sharesInput.value || 0;
    const amount = p * s;
    document.getElementById('modal-amount').textContent = fmtAmount(amount);
    if (modalSide === 'B') {
      document.getElementById('modal-avail-label').textContent = '可用资金';
      document.getElementById('modal-avail').textContent = fmtAmount(Trade.state.cash);
      const fee = amount > 0 ? Trade.calcFees(amount, 'B').total : 0;
      document.getElementById('modal-fee').textContent = amount > 0
        ? `佣金+过户费 ${fee.toFixed(2)} 元，合计需 ${fmtAmount(amount + fee)}` : '--';
    } else {
      const pos = Trade.state.positions[modal.dataset.secid];
      const canSell = Trade.sellable(modal.dataset.secid);
      document.getElementById('modal-avail-label').textContent = '可卖持仓（T+1）';
      document.getElementById('modal-avail').textContent = pos
        ? `${canSell} 股${pos.todayBuy ? `（当日买入锁定 ${pos.todayBuy} 股）` : ''}${pos.frozen ? `（委托冻结 ${pos.frozen} 股）` : ''}` : '0 股（无持仓）';
      const fee = amount > 0 ? Trade.calcFees(amount, 'S').total : 0;
      document.getElementById('modal-fee').textContent = amount > 0
        ? `费用 ${fee.toFixed(2)} 元，预计到手 ${fmtAmount(amount - fee)}` : '--';
    }
  }
  async function searchOrderStock() {
    const query = codeInput.value.trim();
    const request = ++codeRequest;
    const modalVersion = modalRequest;
    codeList.replaceChildren();
    codeList.classList.add('hidden');
    if (!query) return;
    const result = await API.search(query).catch(() => null);
    if (request !== codeRequest || modalVersion !== modalRequest || modal.classList.contains('hidden') ||
        modalSubmitting) return;
    for (const stock of result?.list || []) {
      if (!/^\d{1,2}\.\d{6}$/.test(stock.secid) || App.isIndexSecid(stock.secid)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = stock.secid.split('.')[1] + ' ' + stock.name;
      button.addEventListener('click', () => void openModal('B', null, stock));
      codeList.append(button);
    }
    if (!codeList.childElementCount) codeList.textContent = '未找到可委托股票';
    codeList.classList.remove('hidden');
  }

  codeInput.addEventListener('input', () => {
    ++codeRequest;
    codeList.classList.add('hidden');
    clearTimeout(codeTimer);
    codeTimer = setTimeout(searchOrderStock, 220);
  });
  codeForm.addEventListener('submit', event => {
    event.preventDefault();
    clearTimeout(codeTimer);
    void searchOrderStock();
  });
  document.getElementById('btn-buy').addEventListener('click', () => openModal('B'));
  document.getElementById('btn-sell').addEventListener('click', () => openModal('S'));
  document.getElementById('stock-buy').addEventListener('click', () => {
    if (App.isIndexSecid(App.secid)) {
      UserMod.toast('指数不支持模拟委托，请先选择个股');
      return;
    }
    if (UserMod.isLogin()) {
      void openModal('B');
      return;
    }
    NavHistory.push();
    setView('user');
    setUserPage('login');
    const stock = { secid: App.secid, name: ChartMod.symbolName };
    resumeStockOrder = async ready => {
      await ready;
      if (App.view !== 'user' || userPage !== 'login') return;
      NavHistory.back();
      if (UserMod.isLogin() && Trade.canEdit()) {
        document.getElementById('stock-buy').focus({ preventScroll: true });
        void openModal('B', null, stock);
      }
      else UserMod.toast('交易账户尚未就绪，请稍后重试');
    };
  });
  document.getElementById('stock-back').addEventListener('click', () => {
    if (ChartMod.exitMinline?.()) return;
    if (!NavHistory.back()) setView('quote');
  });
  document.getElementById('stock-watch').addEventListener('click', () => {
    if (App.isIndexSecid(App.secid)) {
      UserMod.toast('请选择个股加入自选');
      return;
    }
    App.addToWatchlist(App.secid, ChartMod.symbolName);
  });
  const drawTools = document.querySelector('.draw-disclosure');
  const narrowChart = matchMedia('(max-width: 760px)');
  const setDrawTools = () => { drawTools.open = !narrowChart.matches; };
  narrowChart.addEventListener('change', setDrawTools);
  setDrawTools();
  const dayBoards = document.getElementById('dc-board-switch');
  dayBoards.addEventListener('click', e => {
    const target = e.target.closest('button[data-board]');
    if (!target) return;
    document.querySelector('.dc-tables').dataset.board = target.dataset.board;
    dayBoards.querySelectorAll('button').forEach(button => {
      button.setAttribute('aria-pressed', String(button === target));
    });
  });
  priceInput.addEventListener('input', () => {
    priceEdited = true;
    updateModalAmount();
  });
  sharesInput.addEventListener('input', updateModalAmount);
  document.getElementById('modal-cancel').addEventListener('click', () => {
    closeOrder();
  });
  confirmBtn.addEventListener('click', async event => {
    const button = event.currentTarget;
    if (button.disabled || modal.classList.contains('hidden')) return;
    const price = +priceInput.value;
    const shares = +sharesInput.value;
    const { secid, name } = modal.dataset;
    const version = modalRequest;
    const side = modalSide;
    const book = modalBook;
    button.disabled = true;
    modalSubmitting = true;
    showMsg('正在提交委托…', true);
    const r = await Trade.submitOrder(state => Trade[side === 'B' ? 'buy' : 'sell'](secid, name, price, shares, book, state), activeReorder?.id);
    if (version !== modalRequest || modal.classList.contains('hidden')) return;
    if (r.err) {
      modalSubmitting = false;
      button.disabled = false;
      showMsg(r.err, false);
      return;
    }
    activeReorder = null;
    if (r.queued) {
      // 委托排队模式：不立即成交，进入队列等待撮合
      showMsg(`委托已提交：${modalSide === 'B' ? '买入' : '卖出'} ${shares} 股 @ ${price.toFixed(2)} 元，已进入盘口排队等待成交（最新价触及委托价即成交），可在「用户 → 委托信息」查看或撤单`, true);
      updateModalAmount();
      modalCloseTimer = setTimeout(closeOrder, 2600);
      return;
    }
    showMsg(`已成交：均价 ${r.avg.toFixed(2)} 元 × ${shares} 股，费用 ${r.fee.toFixed(2)} 元${r.note ? '，' + r.note : ''}`, true);
    updateModalAmount();
    modalCloseTimer = setTimeout(closeOrder, 1400);
  });
  modal.addEventListener('click', e => {
    if (e.target === modal) closeOrder();
  });
  modal.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeOrder();
    }
    if (e.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
      .filter(control => control.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (e.target === dialog || (e.shiftKey ? e.target === first : e.target === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  });
  // 供「委托信息 → 重新委托」按钮调用：打开下单弹窗并预填原委托参数
  window.openTradeModal = (side, reorder) => openModal(side, reorder);

  // 可拖动分区
  initSplitters();
  initKeypad();

  // 全局双击个股名字 → 进入个股界面（排行榜/板块成分/选股/搜索/板块领涨股 任意位置均可）
  // 自选表行除外：主界面（表格铺满）双击由行处理器处理，避免重复压栈打乱 ESC 回退
  document.addEventListener('dblclick', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.target.closest && e.target.closest('#watchlist-table')) return;
    openStockFromEl(e.target);
  });
});

// ===== 指标参数条：图表上方常驻，每组可调参数个数、参数值与每条线的颜色 =====
// 改动经 ChartMod.applyIndicatorParam / setIndicatorColor → klinecharts.overrideIndicator
// 立即重算重绘并写入 localStorage，切换周期 / 个股 / 刷新页面后仍然生效。
const IPB_PRESET_COLORS = [
  '#FFD54F', '#FF9600', '#FF6B6B', '#E11D74',
  '#B388FF', '#935EBD', '#4F7CFF', '#1677FF',
  '#40C4FF', '#01C5C4', '#26C6A5', '#4CD964',
  '#A3E635', '#C0C8D8', '#FFFFFF', '#8A94A6'
];
const IndParams = {
  bar: null, sels: null, layer: null, rows: {}, status: null, _sayTimer: null,
  palette: null, palTarget: null,

  // 参数行用英文缩写（短），完整中文名放在 title 与指标选择器里
  shortName(name) { return name; },
  // 窗格编号随配置变化：主图 + 副图1/2/3
  tagOf(name) {
    if (ChartMod.config && name === ChartMod.config.main) return '主图';
    const i = ChartMod.config ? ChartMod.config.subs.indexOf(name) : -1;
    return i >= 0 ? '副' + (i + 1) : '';
  },
  // 小输入框前的短标签：MA/VOL 用 MA1…；MACD/KDJ 用快/慢/信号、N/M1/M2；
  // 其余指标优先用模板里定义的参数名，否则 P1、P2…；多组时加「2·」「3·」前缀
  fieldLabel(name, i) {
    const d = ChartMod.indicatorDefs[name] || {};
    const gs = d.groupSize || 1;
    // 单参数一组（大多数指标）：直接按序号命名，不要套「2·」「3·」组前缀
    if (gs <= 1) {
      if (name === 'MA' || name === 'VOL') return 'MA' + (i + 1);
      if (d.names && d.names[i]) return d.names[i];
      return 'P' + (i + 1);
    }
    const g = Math.floor(i / gs), k = i % gs;
    const pre = g ? (g + 1) + '·' : '';
    if (name === 'MACD') return pre + (['快', '慢', '信号'][k] || ('P' + (k + 1)));
    if (name === 'KDJ') return pre + (['N', 'M1', 'M2'][k] || ('P' + (k + 1)));
    if (d.names && d.names[k]) return pre + d.names[k];
    return pre + 'P' + (k + 1);
  },
  // 色块对应「输出图元」：MACD 第 3 格是柱、AO 第 1 格是柱，其余按线条序号
  colorLabel(name, i) {
    const d = ChartMod.indicatorDefs[name] || {};
    const gs = d.groupSize || 1;
    const g = Math.floor(i / gs), k = i % gs;
    const pre = g ? (g + 1) + '·' : '';
    if (name === 'MA' || name === 'VOL') return 'MA' + (i + 1) + ' 线';
    if (name === 'MACD') return pre + (['DIF 线', 'DEA 线', g === 0 ? 'MACD 柱' : 'MACD 线'][k] || ('线 ' + (i + 1)));
    if (name === 'KDJ') return pre + (['K 线', 'D 线', 'J 线'][k] || ('线 ' + (i + 1)));
    if (name === 'AO' && i === 0) return '动量柱';
    return '第 ' + (i + 1) + ' 条线';
  },

  init() {
    this.bar = document.getElementById('ind-param-bar');
    this.sels = document.getElementById('ipb-sels');
    this.layer = document.getElementById('pane-param-layer');
    this.status = document.getElementById('ipb-status');
    if (!this.bar || !this.layer || !this.sels) return;
    this.rebuildRows();

    // 折叠状态持久化；无偏好时默认折叠（通达信风格：图表右键 → 修改指标公式参数 呼出）
    let ipbPref = null;
    try { ipbPref = localStorage.getItem('tdx_ipb_collapsed'); } catch (e) {}
    try {
      // 一次性迁移：本次改为「默认隐藏」，老浏览器里已保存的「展开」偏好作废一次
      if (!localStorage.getItem('tdx_ipb_migrated_v2')) {
        localStorage.setItem('tdx_ipb_migrated_v2', '1');
        ipbPref = null;
      }
    } catch (e) {}
    if (ipbPref !== '0') {   // 只有明确存过「0」（用户此后手动展开）才默认展开
      this.layer.classList.add('collapsed');
      this.bar.classList.add('collapsed');   // 仅用于折叠箭头方向
    }
    document.getElementById('ipb-toggle').addEventListener('click', () => {
      const folded = this.layer.classList.toggle('collapsed');
      this.bar.classList.toggle('collapsed', folded);
      try { localStorage.setItem('tdx_ipb_collapsed', folded ? '1' : '0'); } catch (e) {}
      this.syncPositions();
    });
    document.getElementById('ipb-reset').addEventListener('click', () => {
      ChartMod.resetIndicatorParams();
      ChartMod.resetIndicatorColors();
      this.render();
      this.say('已恢复默认参数与线条颜色', true);
    });
    this.initChartMenu();

    // 参数控件分布在四条窗格参数行里，事件统一委托到浮层
    this.layer.addEventListener('change', e => {
      const sel = e.target.closest('.ipb-count');
      if (sel) { this.changeCount(sel.dataset.name, +sel.value); return; }
      const inp = e.target.closest('.ipb-field input');
      if (inp) this.applyGroup(inp.closest('.ipb-group'), inp);
    });
    this.layer.addEventListener('click', e => {
      const swatch = e.target.closest('.ipb-color');
      if (swatch) { this.openPalette(swatch); return; }
      const step = e.target.closest('.ipb-step');
      if (step) {
        const name = step.dataset.name;
        const cur = (ChartMod.indicatorParams[name] || []).length;
        this.changeCount(name, cur + (+step.dataset.delta));
        return;
      }
      const tag = e.target.closest('.ppb-tag');
      if (tag) this.focusGroup(tag.closest('.ppb-row').dataset.name);
    });
    this.layer.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const inp = e.target.closest('.ipb-field input');
      if (inp) { e.preventDefault(); inp.blur(); }
    });
    this.layer.addEventListener('input', e => {
      const inp = e.target.closest('.ipb-field input');
      if (inp) inp.classList.remove('bad');
    });
    // 顶部徽标：点击定位到对应窗格的参数行
    this.sels.addEventListener('click', e => {
      const sel = e.target.closest('.ipb-sel');
      if (sel) { this.expand(); this.focusGroup(sel.dataset.name); }
    });

    // 双击某个窗格 → 展开并聚焦该窗格的参数行
    document.addEventListener('dblclick', e => {
      const t = e.target;
      if (!t || !t.closest || !t.closest('#chart-container')) return;
      if (t.closest('#chart-container div[style*="z-index: 20"][style*="ns-resize"]')) return;
      if (ChartMod.mode !== 'kline' || !ChartMod.chart) return;
      const name = this.nameAtY(e.clientY);
      if (name) { this.expand(); this.focusGroup(name); }
    });

    this.initPalette();
    this.render();
    this.watchLayout();
    // 数值行定期刷新：K线数据轮询更新后无需手动触发
    this._valsTimer = setInterval(() => {
      if (ChartMod.mode === 'kline' && ChartMod.chart) this.updateValues();
    }, 3000);
  },

  // ===== 图表右键菜单（通达信风格）=====
  // 参数行默认隐藏，右键图表呼出菜单展开；其余菜单项复用既有按钮的行为。
  initChartMenu() {
    const menu = document.getElementById('chart-menu');
    const stage = document.getElementById('chart-stage');
    if (!menu || !stage || this._menuInited) return;
    this._menuInited = true;
    stage.addEventListener('contextmenu', e => {
      e.preventDefault();
      const item = menu.querySelector('[data-act="params"]');
      item.textContent = this.layer.classList.contains('collapsed')
        ? '修改指标公式参数' : '隐藏指标参数行';
      // 右键落在画线上时追加「删除该线条」：优先用库回调记录的实例，退回坐标命中检测
      const delBtn = menu.querySelector('[data-act="delline"]');
      const nameOf = i => i.name || (i.getName && i.getName());
      const tName = n => ({ segment: '线段', priceLine: '水平线', fibonacciLine: '斐波那契', preciseTag: '精确值标签' }[n] || n);
      let hit = null;
      if (typeof ChartMod !== 'undefined' && ChartMod.chart) {
        const rcId = ChartMod._rcOverlayId;   // klinecharts onRightClick 回调记录（画线均挂了该回调）
        ChartMod._rcOverlayId = null;
        if (rcId) hit = ChartMod.overlayInstances().find(i => i.id === rcId);
        if (!hit) hit = ChartMod.overlayHitTest(e.clientX, e.clientY);
      }
      if (hit) {
        ChartMod._pendingDeleteId = hit.id;
        delBtn.textContent = '删除该线条（' + tName(nameOf(hit)) + '）';
        delBtn.classList.remove('hidden');
      } else {
        ChartMod._pendingDeleteId = null;
        delBtn.classList.add('hidden');
      }
      // 板块相关项动态化：显示当前板块名，未在当前板块时禁用「移除」
      const wldel = menu.querySelector('#chart-menu-wldel');
      if (wldel && App.secid) {
        const cb = App.curBoard();
        const inCur = cb.stocks.some(x => x.s === App.secid);
        wldel.textContent = inCur ? `从「${cb.name}」移除` : '从板块中移除';
        wldel.disabled = !inCur;
      }
      menu.classList.remove('hidden');
      const mw = menu.offsetWidth || 160, mh = menu.offsetHeight || 132;
      menu.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - mw - 6)) + 'px';
      menu.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - mh - 6)) + 'px';
    });
    menu.addEventListener('click', e => {
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const a = act.dataset.act;
      if (a === 'params') {
        // 与 ipb-toggle 同一套折叠逻辑，写入同一份偏好
        const folded = this.layer.classList.toggle('collapsed');
        this.bar.classList.toggle('collapsed', folded);
        try { localStorage.setItem('tdx_ipb_collapsed', folded ? '1' : '0'); } catch (e2) {}
        this.syncPositions();
      } else if (a === 'subpanes') {
        document.getElementById('spd-open').click();
      } else if (a === 'reset') {
        document.getElementById('ipb-reset').click();
      } else if (a === 'delline') {
        // 删除单条画线：同步清掉挂靠的精确值标签并重写该股存档
        const nm = (typeof ChartMod !== 'undefined' && ChartMod.deleteOverlayById)
          ? ChartMod.deleteOverlayById(ChartMod._pendingDeleteId) : null;
        ChartMod._pendingDeleteId = null;
        if (nm) {
          const tName = { segment: '线段', priceLine: '水平线', fibonacciLine: '斐波那契', preciseTag: '精确值标签' }[nm] || nm;
          const tip = document.getElementById('draw-tip');
          if (tip) {
            tip.textContent = '已删除该' + tName + '（存档同步更新）';
            tip.classList.remove('hidden');
            clearTimeout(tip.__hideT);
            tip.__hideT = setTimeout(() => tip.classList.add('hidden'), 2200);
          }
        }
      } else if (a === 'cleardraw') {
        const sc = document.getElementById('overlay-clear-scope');
        if (sc) sc.value = 'all';   // 右键菜单「清除全部画线」强制清全部，不受清除范围下拉影响
        document.getElementById('overlay-clear').click();
      } else if (a === 'wladd') {
        // 加入自选股（当前板块）
        App.addToWatchlist(App.secid, ChartMod.symbolName || '');
      } else if (a === 'toboard') {
        // 加入到指定板块（复用行情报价的板块选择弹窗）
        if (typeof QuoteBoard !== 'undefined') QuoteBoard.openBoardPicker(App.secid, ChartMod.symbolName || '');
      } else if (a === 'wldel') {
        // 从当前板块移除
        App.removeFromBoard(App.secid);
      } else if (a === 'boards') {
        // 所属板块涨幅榜：滚动到图表下方的板块区
        const sb = document.getElementById('stock-boards');
        if (sb) sb.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      menu.classList.add('hidden');
    });
    // 点击菜单外 / 滚轮 → 收起；Esc 在 capture 阶段收起并阻断，
    // 避免 app.js 的 Esc 链（关弹窗 → 导航回退 → 收面板）被误触发
    document.addEventListener('mousedown', e => {
      if (!menu.classList.contains('hidden') && !menu.contains(e.target)) menu.classList.add('hidden');
    });
    stage.addEventListener('wheel', () => menu.classList.add('hidden'), { passive: true });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!menu.classList.contains('hidden')) {
        menu.classList.add('hidden');
        e.preventDefault(); e.stopPropagation();
      }
    }, true);
  },

  // 参数行数量随「主图 + 1~3 副图」配置变化：每次换指标/改数量后重建
  rebuildRows() {
    if (!this.layer) return;
    const names = (typeof ChartMod !== 'undefined' && ChartMod.activeNames)
      ? ChartMod.activeNames() : ['MA', 'VOL', 'MACD', 'KDJ'];
    this.rows = {};
    this.layer.innerHTML = names.map(n =>
      '<div class="ppb-row" data-name="' + n + '"></div>').join('');
    this.layer.querySelectorAll('.ppb-row').forEach(r => { this.rows[r.dataset.name] = r; });
  },

  // ===== 各条参数行贴合对应窗格顶部 =====
  // getAllDrawPanes() 的 getBounding().top 是相对 #chart-container 的偏移，
  // 与浮层（#chart-stage 内绝对定位、与 #chart-container 同尺寸）的坐标系一致。
  syncPositions() {
    if (!this.layer || !Object.keys(this.rows).length) return;
    const c = ChartMod.chart;
    if (!c || ChartMod.mode !== 'kline') { this.layer.style.display = 'none'; return; }
    this.layer.style.display = '';
    // 图表区较窄时把主图参数行右端的行情摘要精简为「收 / 量」，优先保证参数控件完整
    const box = document.getElementById('chart-container');
    this.layer.classList.toggle('narrow', !!box && box.clientWidth < 760);
    // 容器被挤矮时先把窗格压回容器内，否则最后一个窗格（KDJ）会被裁掉
    try { if (ChartMod.fitPanesIfOverflow) ChartMod.fitPanesIfOverflow(); } catch (e) {}
    let panes = [];
    try { panes = c.getAllDrawPanes() || []; } catch (e) {}
    Object.keys(this.rows).forEach(name => {
      const row = this.rows[name];
      const p = panes.find(x => x.getId() === ChartMod.paneIdOf(name));
      const b = p && p.getBounding();
      if (!b || b.height < 12) { row.style.visibility = 'hidden'; return; }
      row.style.visibility = '';
      row.style.top = Math.round(b.top) + 'px';
      row.style.height = Math.min(19, Math.max(14, Math.round(b.height) - 2)) + 'px';
      row.classList.toggle('tiny', b.height < 34);
    });
  },

  // 拖拽分隔条、窗口缩放、板块卡片异步撑开布局时都要重新定位
  watchLayout() {
    const box = document.getElementById('chart-container');
    if (!box) return;
    const sync = () => this.syncPositions();
    window.addEventListener('resize', sync);
    if (window.ResizeObserver) {
      try { new ResizeObserver(sync).observe(box); } catch (e) {}
    }
    if (window.MutationObserver) {
      try {
        new MutationObserver(sync).observe(box,
          { attributes: true, subtree: true, attributeFilter: ['style'] });
      } catch (e) {}
    }
    // 拖动分隔条时按帧跟随（库可能只改内部布局而不改 DOM 样式），
    // 同时暂时禁用参数行的鼠标命中，避免挡住拖拽与十字光标
    let dragging = false, raf = 0;
    const loop = () => { if (!dragging) return; this.syncPositions(); raf = requestAnimationFrame(loop); };
    box.addEventListener('pointerdown', e => {
      dragging = true;
      const onSep = e.target && e.target.closest &&
        e.target.closest('div[style*="z-index: 20"][style*="ns-resize"]');
      this.layer.classList.toggle('dragging', !!onSep);
      cancelAnimationFrame(raf);
      loop();
    });
    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      cancelAnimationFrame(raf);
      this.layer.classList.remove('dragging');
      this.syncPositions();
    });
    // 数据 / 板块卡片 / 盘口分批次撑开布局，多个时间点兜底校正
    [0, 120, 300, 1000, 2500].forEach(ms => setTimeout(sync, ms));
  },

  // ===== 线条颜色：小色块 + 浮层调色板 =====
  initPalette() {
    this.palette = document.getElementById('ipb-palette');
    if (!this.palette) return;
    document.getElementById('ipb-pal-swatches').innerHTML = IPB_PRESET_COLORS.map(c =>
      '<button type="button" class="ipb-swatch" data-color="' + c +
      '" style="--ipb-c:' + c + '" title="' + c + '"></button>').join('');
    document.getElementById('ipb-pal-swatches').addEventListener('click', e => {
      const b = e.target.closest('.ipb-swatch');
      if (b) this.pickColor(b.dataset.color);
    });
    // 原生取色器用 change（选完才触发），避免拖动时反复重绘
    document.getElementById('ipb-pal-custom').addEventListener('change', e => {
      this.pickColor(e.target.value);
    });
    document.getElementById('ipb-pal-default').addEventListener('click', () => this.pickColor(null));
    document.getElementById('ipb-pal-close').addEventListener('click', () => this.closePalette());
    document.addEventListener('mousedown', e => {
      if (this.palette.classList.contains('hidden')) return;
      if (!this.palette.contains(e.target) && !e.target.closest('.ipb-color')) this.closePalette();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.palette && !this.palette.classList.contains('hidden')) this.closePalette();
    });
  },
  openPalette(btn) {
    if (!this.palette) return;
    const name = btn.dataset.name, i = +btn.dataset.i;
    this.palTarget = { name, i };
    document.getElementById('ipb-pal-title').textContent = name + ' · ' + this.colorLabel(name, i) + ' 颜色';
    document.getElementById('ipb-pal-custom').value = ChartMod.displayColor(name, i);
    this.palette.classList.remove('hidden');
    // fixed 定位：不受 chart-area 的 overflow:hidden 裁切，下方空间不足时翻到上方
    const r = btn.getBoundingClientRect();
    const w = this.palette.offsetWidth || 212, h = this.palette.offsetHeight || 128;
    let left = Math.min(r.left, window.innerWidth - w - 8);
    let top = r.bottom + 5;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 5);
    this.palette.style.left = Math.max(8, left) + 'px';
    this.palette.style.top = top + 'px';
  },
  closePalette() {
    if (this.palette) this.palette.classList.add('hidden');
    this.palTarget = null;
  },
  pickColor(color) {
    if (!this.palTarget) return;
    const { name, i } = this.palTarget;
    ChartMod.setIndicatorColor(name, i, color);
    // 只更新这一颗色块，不重建整行参数（保持横向滚动位置与输入焦点）
    const btn = this.layer.querySelector('.ipb-color[data-name="' + name + '"][data-i="' + i + '"]');
    if (btn) {
      btn.style.setProperty('--ipb-c', ChartMod.displayColor(name, i));
      btn.title = this.colorLabel(name, i) + ' 颜色 ' + ChartMod.displayColor(name, i);
    }
    this.say(name + ' · ' + this.colorLabel(name, i) + (color ? ' → ' + color : ' → 默认色') + ' 已生效', true);
    this.closePalette();
  },

  // 按 y 坐标判断双击落在哪个窗格
  nameAtY(y) {
    const c = ChartMod.chart;
    const box = document.getElementById('chart-container').getBoundingClientRect();
    if (!c || !box || typeof c.getAllDrawPanes !== 'function') return null;
    const ry = y - box.top;
    let hit = null;
    c.getAllDrawPanes().forEach(p => {
      const b = p.getBounding();
      if (b.height <= 0) return;                       // 忽略被压扁为 0 的窗格
      if (ry >= b.top && ry < b.top + b.height) hit = p.getId();
    });
    if (!hit) return null;
    return ChartMod.activeNames().find(n => ChartMod.paneIdOf(n) === hit) || null;
  },

  render() {
    const cur = ChartMod.indicatorParams;
    const defs = ChartMod.indicatorDefs;
    const names = ChartMod.activeNames();
    const mainName = ChartMod.config.main;
    // 顶部控制栏：每个启用指标一个徽标，显示当前参数个数，点击可定位到对应窗格
    this.sels.innerHTML = cur ? names.map(n => {
      const v = cur[n] || [];
      const cn = (defs[n] && defs[n].cn) || n;
      return '<span class="ipb-sel ' + (n === mainName ? 'main' : '') + '" data-name="' + n +
        '" title="' + cn + ' · 点击定位到 ' + this.tagOf(n) + ' 图上的参数">' + this.tagOf(n) +
        ' <b>' + n + '</b><i>(' + v.length + ')</i></span>';
    }).join('') : '';
    if (!cur) {
      names.forEach(n => {
        if (this.rows[n]) this.rows[n].innerHTML = '<span class="ipb-note">图表未初始化</span>';
      });
      return;
    }
    // 每组的参数个数、参数值与线色控件，分别写进对应窗格上方的那一行
    names.forEach(n => {
      const row = this.rows[n];
      if (!row) return;
      const d = defs[n], v = cur[n] || [];
      const fixed = d.minCount === d.maxCount;   // 模板不会随参数个数重生成曲线 → 个数固定
      const opts = Array.from({ length: d.maxCount - d.minCount + 1 }, (_, k) => {
        const c = d.minCount + k;
        return '<option value="' + c + '"' + (c === v.length ? ' selected' : '') + '>' + c + '</option>';
      }).join('');
      const countHtml = fixed
        ? '<span class="ipb-count-box fixed" title="' + d.hint + '"><em>' + v.length + ' 个 · 固定</em></span>'
        : '<span class="ipb-count-box" title="' + d.hint + '（可设 ' + d.minCount + '~' + d.maxCount + ' 个）">' +
            '<select class="ipb-count" data-name="' + n + '">' + opts + '</select><em>个</em>' +
          '</span>';
      const fields = v.map((val, i) => {
        const label = this.fieldLabel(n, i);
        const color = ChartMod.displayColor(n, i);
        return '<span class="ipb-field" title="' + d.title + ' 第 ' + (i + 1) + ' 个参数">' +
            '<span class="ipb-flabel">' + label + '</span>' +
            '<input type="text" inputmode="numeric" value="' + val + '" spellcheck="false" autocomplete="off">' +
            '<button type="button" class="ipb-color" data-name="' + n + '" data-i="' + i +
              '" style="--ipb-c:' + color + '" title="' + this.colorLabel(n, i) + ' 颜色 ' + color + '（点击修改）"></button>' +
          '</span>';
      }).join('');
      row.innerHTML = '<span class="ppb-vals"></span>' +
        '<div class="ipb-group" data-name="' + n + '">' +
        '<span class="ppb-tag" title="' + d.cn + ' ' + n + ' · 点击定位参数">' +
          this.tagOf(n) + ' <b>' + this.shortName(n) + '</b></span>' +
        countHtml +
        '<div class="ipb-fields">' + (fields || '<span class="ipb-note">' + (n === 'VOL' ? '仅量柱' : '无参数') + '</span>') + '</div>' +
        (fixed ? '' : '<span class="ipb-stepper">' +
          '<button type="button" class="ipb-step" data-name="' + n + '" data-delta="-1" title="减少一个参数">−</button>' +
          '<button type="button" class="ipb-step" data-name="' + n + '" data-delta="1" title="增加一个参数">+</button>' +
        '</span>') +
        (n === mainName ? '<span class="ppb-quote" id="ppb-quote"></span>' : '') +
      '</div>';
    });
    this.updateQuote(ChartMod.lastKline);
    this.updateValues();
    this.syncPositions();
  },

  // ===== 左上角指标数值行：显示各图元在当前K线（默认最新一根，十字光标悬停时跟随）的数值 =====
  // 颜色与图上线条一致（取指标实例 styles 的 lines/bars，未自定义时用内置调色板）。
  _crossIdx: null, _valsSub: false, _valsTimer: null,

  fmtPv(n, key, v, precision) {
    const x = +v;
    if (!Number.isFinite(x)) return '';
    if (n === 'VOL') {                       // 量类数值：手 → 万手/亿手
      const a = Math.abs(x);
      if (a >= 1e8) return (x / 1e8).toFixed(2) + '亿手';
      if (a >= 1e4) return (x / 1e4).toFixed(2) + '万手';
      return Math.round(x) + '手';
    }
    const a = Math.abs(x);
    if (a >= 1e8) return (x / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (x / 1e4).toFixed(2) + '万';
    const p = Number.isFinite(+precision) && +precision >= 0 && +precision <= 6 ? +precision : 2;
    return x.toFixed(p);
  },

  updateValues() {
    if (!this.layer) return;
    const c = ChartMod.chart;
    if (!c || ChartMod.mode !== 'kline') return;
    // 十字光标订阅（懒注册一次）：悬停时数值跟随光标所在K线，移出后回到最新一根
    if (!this._valsSub) {
      try {
        c.subscribeAction('onCrosshairChange', d => {
          this._crossIdx = d && typeof d.dataIndex === 'number' ? d.dataIndex : null;
          this.updateValues();
        });
        this._valsSub = true;
        // 兜底：部分版本鼠标移出图表不派发 crosshair 离开事件，数值会停在旧位置
        const box = document.getElementById('chart-container');
        if (box && !box.__valsLeaveBound) {
          box.__valsLeaveBound = true;
          box.addEventListener('mouseleave', () => {
            if (this._crossIdx != null) { this._crossIdx = null; this.updateValues(); }
          });
        }
      } catch (e) { /* 低版本无此事件 */ }
    }
    const chartStyles = (() => { try { return c.getStyles().indicator || {}; } catch (e) { return {}; } })();
    ChartMod.activeNames().forEach(n => {
      const row = this.rows[n];
      if (!row) return;
      const el = row.querySelector('.ppb-vals');
      if (!el) return;
      let inst = null;
      try { inst = c.getIndicatorByPaneId(ChartMod.paneIdOf(n), n); } catch (e) {}
      const result = (inst && inst.result) || [];
      const figs = ((inst && inst.figures) || []).filter(f => f && f.key && f.type !== 'circle');
      if (!figs.length || !result.length) {
        el.innerHTML = '<span class="pv-item" style="color:var(--dim)">计算中…</span>';
        return;
      }
      let idx = result.length - 1;
      if (this._crossIdx != null && this._crossIdx >= 0 && this._crossIdx < result.length) idx = this._crossIdx;
      const d = result[idx] || {};
      const lines = (inst && inst.styles && inst.styles.lines) || chartStyles.lines || [];
      const bars = (inst && inst.styles && inst.styles.bars) || chartStyles.bars || null;
      const prec = inst && Number.isFinite(+inst.precision) ? +inst.precision : null;
      let li = 0, bi = 0;
      const html = figs.map(f => {
        const v = d[f.key];
        if (v == null || !Number.isFinite(+v)) return '';
        const title = String(f.title || f.key).replace(/[:：]\s*$/, '').trim() || f.key;
        let col = '';
        if (f.type === 'bar') {
          const b = bars && bars[Math.min(bi++, bars.length - 1)];
          if (b) col = (b.upColor != null && b.downColor != null) ? (+v >= 0 ? b.upColor : b.downColor) : (b.upColor || b.color || '');
        } else { const l = lines[li++]; col = (l && l.color) || ''; }
        return '<span class="pv-item"><i style="' + (col ? 'color:' + col : '') + '">' + title +
          '</i><b>' + this.fmtPv(n, f.key, v, prec) + '</b></span>';
      }).join('');
      el.innerHTML = html || '<span class="pv-item" style="color:var(--dim)">' + n + '</span>';
    });
  },

  // 主图参数行右侧补上最新开高低收/成交量：原图例被参数行盖住，信息不丢
  updateQuote(list) {
    const el = this.layer && this.layer.querySelector('#ppb-quote');
    if (!el) return;
    const d = list && list[list.length - 1];
    if (!d) { el.textContent = ''; return; }
    const f = v => (v != null && Number.isFinite(+v)) ? (+v).toFixed(2) : '—';
    let vol = '';
    if (d.volume != null && Number.isFinite(+d.volume)) {
      const v = +d.volume;
      vol = ' <i>量</i><b>' + (v >= 1e8 ? (v / 1e8).toFixed(2) + '亿'
        : v >= 1e4 ? (v / 1e4).toFixed(1) + '万' : String(v)) + '</b>';
    }
    el.innerHTML = '<span class="q-ohl"><i>开</i><b>' + f(d.open) + '</b> <i>高</i><b>' + f(d.high) +
      '</b> <i>低</i><b>' + f(d.low) + '</b></span> ' +
      '<i>收</i><b>' + f(d.close) + '</b>' + vol;
  },

  expand() {
    this.layer.classList.remove('collapsed');
    this.bar.classList.remove('collapsed');
    try { localStorage.setItem('tdx_ipb_collapsed', '0'); } catch (e) {}
    this.syncPositions();
  },
  focusGroup(name, focusInput = true) {
    const row = this.rows[name];
    if (!row) return;
    Object.keys(this.rows).forEach(n => {
      this.rows[n].classList.remove('focused');
      const s = this.sels.querySelector('.ipb-sel[data-name="' + n + '"]');
      if (s) s.classList.remove('focused');
    });
    row.classList.add('focused');
    const sel = this.sels.querySelector('.ipb-sel[data-name="' + name + '"]');
    if (sel) sel.classList.add('focused');
    const fs = row.querySelector('.ipb-fields');
    if (fs) fs.scrollLeft = 0;
    if (!focusInput) return;
    const inp = row.querySelector('input');
    if (inp) { inp.focus(); inp.select(); }
  },
  say(msg, ok) {
    if (!this.status) return;
    this.status.textContent = msg;
    this.status.className = 'ipb-status' + (msg ? (ok ? ' ok' : ' bad') : '');
    clearTimeout(this._sayTimer);
    if (msg) this._sayTimer = setTimeout(() => {
      this.say('', true);
      if (this.layer) this.layer.querySelectorAll('input.bad').forEach(i => i.classList.remove('bad'));
    }, 4000);
  },

  // 每组小框各代表一个参数：逐格读数 → 校验 → 应用
  applyGroup(g, changedInput) {
    const name = g.dataset.name;
    const inputs = Array.prototype.slice.call(g.querySelectorAll('.ipb-field input'));
    const arr = [];
    let bad = null;
    inputs.forEach(inp => {
      const p = ChartMod.parseIndicatorInput(inp.value);
      if (!p || p.length !== 1) { bad = bad || inp; arr.push(NaN); }
      else arr.push(p[0]);
    });
    // 校验失败时把整组小框回填成当前生效值，保证界面与图表状态一致
    const revert = () => {
      const cur = ChartMod.indicatorParams[name] || [];
      inputs.forEach((inp, i) => { inp.value = cur[i] != null ? cur[i] : ''; });
    };
    if (bad) {
      revert();
      bad.classList.add('bad');
      this.say(name + '：每格填 1 个 1~' + ChartMod.indicatorDefs[name].maxVal + ' 的整数', false);
      return false;
    }
    const r = ChartMod.applyIndicatorParam(name, arr);
    if (!r.ok) {
      revert();
      if (changedInput) changedInput.classList.add('bad');
      this.say(name + '：' + r.msg, false);
      return false;
    }
    inputs.forEach(i => i.classList.remove('bad'));
    this.say(name + ' → ' + (arr.join(',') || '仅量柱') + ' 已生效', true);
    return true;
  },

  // 参数个数下拉 / +− 按钮：增减小输入框并立即应用
  // MA 1~8 条、VOL 0~6 条；MACD / KDJ 3~9 个（每 3 个一组叠加多套曲线）
  changeCount(name, n) {
    const d = ChartMod.indicatorDefs[name];
    if (!d) return;
    if (!Number.isInteger(n) || n < d.minCount || n > d.maxCount) {
      this.say(name + ' 参数个数限 ' + d.minCount + '~' + d.maxCount + ' 个', false);
      return;
    }
    const cur = (ChartMod.indicatorParams[name] || []).slice();
    if (n === cur.length) return;
    const next = [];
    for (let i = 0; i < n; i++) next.push(i < cur.length ? cur[i] : ChartMod.valueForIndex(name, i));
    const r = ChartMod.applyIndicatorParam(name, next);
    if (!r.ok) { this.say(name + '：' + r.msg, false); this.render(); return; }
    this.render();
    this.focusGroup(name, false);
    this.say(name + ' 参数个数 ' + cur.length + ' → ' + n + ' 已生效', true);
  }
};

onTerminalReady(() => {
  try { IndParams.init(); } catch (e) { console.error('指标参数条初始化失败', e); }
});
