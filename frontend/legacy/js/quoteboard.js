// 行情报价主界面（通达信式）：全A股（142 列超宽表，虚拟滚动 + 本地缓存）/ 板块（内部再分 行业·概念·地区）列表与成分股
// 点击 / 双击 / 回车 个股 → 进入「个股分析」（原 K线界面）；右键菜单：打开 / 加自选 / 移除 / 所属板块。

// ===== 全A股数据本地缓存（IndexedDB）=====
// 全市场约 5200 只 × 153 字段 ≈ 17MB。localStorage 上限仅 5MB 且同步阻塞，装不下；
// IndexedDB 配额为磁盘可用空间的一定比例（通常几百 MB ~ GB），足够容纳。
// 分块布局：{ k:'meta', updatedAt, complete, total } + { k:'c0', i:0, list:[{s:secid, d:{...}}] }
const AStockCache = {
  DB: 'tdx_astock', VER: 1, STORE: 'chunks', _db: null,

  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('no indexedDB'));
      const r = indexedDB.open(this.DB, this.VER);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains(this.STORE)) db.createObjectStore(this.STORE, { keyPath: 'k' });
      };
      r.onsuccess = () => { this._db = r.result; res(this._db); };
      r.onerror = () => rej(r.error);
    });
  },

  async _store(mode) {
    const db = await this.open();
    return db.transaction(this.STORE, mode).objectStore(this.STORE);
  },

  // 读回全量：拼装 secids 顺序 + secid→行情 映射
  async readAll() {
    const st = await this._store('readonly');
    const rows = await new Promise((res, rej) => {
      const r = st.getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => rej(r.error);
    });
    const meta = rows.find(x => x.k === 'meta') || null;
    const secids = [], map = {};
    rows.filter(x => x.k !== 'meta').sort((a, b) => (a.i || 0) - (b.i || 0))
      .forEach(c => (c.list || []).forEach(it => {
        if (!(it.s in map)) secids.push(it.s);
        map[it.s] = it.d;
      }));
    return { meta, secids, map };
  },

  // 行情块和完整标记在同一事务中替换。
  async replace(secids, rows, epoch, membershipCoverage) {
    const st = await this._store('readwrite');
    const tx = st.transaction;
    st.clear();
    for (let start = 0; start < secids.length; start += 300) {
      const i = start / 300;
      const list = secids.slice(start, start + 300).map(s => ({ s, d: rows[s] || {} }));
      st.put({ k: 'c' + i, i, list });
    }
    st.put({ k: 'meta', updatedAt: Date.now(), complete: true, total: secids.length, epoch, membershipCoverage });
    await new Promise((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  },

  async clear() {
    const st = await this._store('readwrite');
    const tx = st.transaction;
    st.clear();
    await new Promise((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }
};

const QuoteBoard = {
  kind: 'quote',            // 'quote' | 'sector' | 'sectorStocks' | 'screener' | 'trade'
  useLightQuotes() {
    return matchMedia('(max-width: 760px)').matches ||
      (screen.width <= 900 && matchMedia('(hover: none)').matches);
  },
  sectorName: '',
  boardSecids: [],
  data: {},

  init() {
    if (window.__qbInited) return;
    window.__qbInited = true;
    const summary = document.querySelector('.quote-summary');
    const summaryName = document.getElementById('quote-summary-name');
    const summaryCode = document.getElementById('quote-summary-code');
    const summaryPrice = document.getElementById('quote-summary-price');
    const summaryChange = document.getElementById('quote-summary-change');
    const summaryAmount = document.getElementById('quote-summary-amount');
    const summaryTurnover = document.getElementById('quote-summary-turnover');
    const desktop = matchMedia('(min-width: 1101px)');
    let visibleStock;
    const syncSummary = secid => {
      if (!desktop.matches || this.kind !== 'quote' || !secid) {
        summary.hidden = true;
        return;
      }
      const data = wlDerive(this._vbData?.map[secid] || {});
      const name = data.name || secid.split('.')[1];
      visibleStock = { secid, name };
      summaryName.textContent = name;
      summaryCode.textContent = secid.split('.')[1];
      for (const [element, field] of [[summaryPrice, 'price'], [summaryChange, 'pct'], [summaryAmount, 'amount'], [summaryTurnover, 'turnover']]) {
        const column = WL_COLS.find(col => col.k === field);
        const value = App.wlFmt(column, data);
        element.textContent = value.text;
        element.className = value.cls || '';
      }
      summary.hidden = false;
    };
    const quotes = document.getElementById('qb-table');
    quotes.addEventListener('pointerover', event => {
      const row = event.target.closest('tr[data-secid]');
      if (row && !row.contains(event.relatedTarget)) syncSummary(row.dataset.secid);
    });
    const syncDefaultSummary = () => syncSummary(this._vbData?.secids[0]);
    desktop.addEventListener('change', syncDefaultSummary);
    this.refreshSummary = () => syncSummary(visibleStock && this._vbData?.map[visibleStock.secid]
      ? visibleStock.secid : this._vbData?.secids[0]);
    document.getElementById('quote-summary-open').addEventListener('click', () => {
      if (visibleStock) enterAnalysis(visibleStock.secid, visibleStock.name);
    });
    const fields = document.getElementById('qb-fields');
    fields.addEventListener('click', () => {
      const wrap = document.getElementById('qb-wrap');
      const full = wrap.classList.toggle('quote-all-fields');
      fields.textContent = full ? '收起字段' : '完整字段';
      fields.setAttribute('aria-expanded', String(full));
      wrap.scrollLeft = 0;
      this._vbCalibrated = false;
      this.vbRender(true);
    });
    document.getElementById('rank-more').addEventListener('click', () => void this.loadRankPages());
    matchMedia('(max-width: 760px)').addEventListener('change', ({ matches }) => {
      if (this._vbData) this.applyFreeze(this._vbData.cols, matches ? 2 : 4);
      this._vbCalibrated = false;
      this.vbRender(true);
      this.syncGroup();
    });
    const backFromRank = () => {
      if (!NavHistory.back()) this.activateTab('quote');
    };
    document.getElementById('rank-back').addEventListener('click', backFromRank);
    document.getElementById('quote-rank-close').addEventListener('click', backFromRank);
    const size = document.getElementById('quote-rank-size');
    size.addEventListener('click', () => {
      const compact = document.body.classList.toggle('quote-ranking-compact');
      size.textContent = compact ? '⤢ 全屏' : '⤡ 还原';
    });

    // 顶部板块切换：行情报价 / 板块（板块内部再分 行业/概念/地区 三个子标签）
    const tabs = document.getElementById('qb-tabs');
    tabs.addEventListener('click', e => {
      const b = e.target.closest('button[data-kind]');
      if (b) { if (typeof NavHistory !== 'undefined') NavHistory.push(); this.activateTab(b.dataset.kind); }
    });

    // 板块界面内部分类切换：行业板块 / 概念板块 / 地区板块
    const subtabs = document.getElementById('qb-subtabs');
    subtabs.addEventListener('click', e => {
      const b = e.target.closest('button[data-stype]');
      if (!b || b.classList.contains('active')) return;
      if (typeof NavHistory !== 'undefined') NavHistory.push();
      this.loadSector(b.dataset.stype);
    });

    // 返回：优先按 ESC 导航历史逐步回退，栈空再退回板块列表 / 行情报价
    document.getElementById('qb-back').addEventListener('click', () => {
      if (this.kind === 'sectorStocks' && this.sectorBk === this.marketRegion) {
        location.assign('/market/');
        return;
      }
      if (!(typeof NavHistory !== 'undefined' && NavHistory.back())) {
        this.activateTab(this.kind === 'sectorStocks' ? 'sector' : 'quote');
      }
    });

    // 右键菜单动作
    const menu = document.getElementById('qb-menu');
    menu.addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      this.hideMenu(true);
      this.runMenu(b.dataset.act);
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#qb-menu') && !e.target.closest('tr[data-secid]')) this.hideMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || menu.classList.contains('hidden')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.hideMenu(true);
    });

    // 加入到指定板块 弹窗
    this.bindBoardPicker();

    const params = new URLSearchParams(location.search);
    const region = params.get('region');
    const sector = region || params.get('sector');
    const type = region ? 'region' : params.get('sectorType');
    if (App.view === 'quote' && sector && ['industry', 'region'].includes(type) &&
        /^(?:BK\d+|(?:diyu|hangye)_[a-z0-9_]+)$/i.test(sector)) {
      const name = params.get('name') || sector;
      this.marketRegion = region;
      this._sectorType = type;
      this.openSector(sector, /^[\p{Script=Han}A-Za-z0-9 ·-]{1,40}$/u.test(name) ? name : sector);
      return;
    }
    this.activateTab('quote');
  },

  activateTab(kind) {
    if (kind !== 'rank' && this.kind === 'rank') this.restoreQuoteTable();
    this.kind = kind;
    this.activeSecid = App.secid || '';
    this.refreshSummary();
    document.getElementById('quote-heading').textContent =
      { rank: '个股排行榜', sector: '板块列表', screener: '选股筛选', trade: '模拟交易' }[kind] || '行情报价';
    if (kind !== 'quote') this.qbGen = (this.qbGen || 0) + 1;   // 切走：终止进行中的全A股加载，防止其完成后覆盖当前视图
    document.querySelectorAll('#qb-tabs button[data-kind]').forEach(b =>
      b.classList.toggle('active', b.dataset.kind === kind));
    document.getElementById('qb-back').classList.add('hidden');
    document.getElementById('qb-board-community').classList.add('hidden');
    document.getElementById('qb-hint').textContent = '';
    // 整页视图：选股 / 模拟交易（原底部面板，已上移为顶部标签）
    if (kind === 'screener' || kind === 'trade') {
      this.stopLive();
      this._vbData = null;
      this.showPage(kind);
      return;
    }
    this.showTable();
    // 板块子标签（行业/概念/地区）只在板块视图（列表/成分股）显示
    document.getElementById('qb-subtabs').classList.toggle('hidden', kind !== 'sector');
    if (kind === 'quote') this.loadQuote();
    else if (kind === 'rank') {
      document.getElementById('rank-wide-host').append(document.getElementById('qb-wrap'));
      document.body.classList.add('quote-ranking');
      document.getElementById('quote-rank-size').textContent =
        document.body.classList.contains('quote-ranking-compact') ? '⤢ 全屏' : '⤡ 还原';
      this.loadQuoteRank();
    }
    else this.loadSector(this._sectorType || 'industry');
  },

  // 显示整页面板（选股 / 模拟交易）：隐藏行情表与板块子标签
  showPage(kind) {
    const id = kind === 'screener' ? 'panel-screener' : 'panel-trade';
    document.getElementById('qb-wrap').classList.add('hidden');
    document.getElementById('qb-subtabs').classList.add('hidden');
    document.getElementById('qb-groups').classList.add('hidden');
    document.querySelectorAll('#quote-board .panel-page').forEach(p => p.classList.add('hidden'));
    const el = document.getElementById(id);
    el.classList.remove('hidden');
    document.getElementById('qb-hint').textContent =
      kind === 'screener' ? '设置条件后点击「开始选股」· 点击结果行进入「个股分析」'
                          : '模拟交易：买入 / 卖出下单 · 持仓与资金实时结算';
    if (kind === 'trade' && typeof Trade !== 'undefined') {
      Trade.render();
      requestAnimationFrame(() => Trade.drawEquity());   // 画布可见后再绘制，尺寸才正确
    }
  },

  // 回到行情表视图：隐藏两个整页面板
  showTable() {
    document.querySelectorAll('#quote-board .panel-page').forEach(p => p.classList.add('hidden'));
    document.getElementById('qb-wrap').classList.remove('hidden');
  },

  restoreQuoteTable() {
    document.getElementById('qb-groups').after(document.getElementById('qb-wrap'));
    document.body.classList.remove('quote-ranking', 'quote-ranking-compact');
  },

  loadQuoteRank() {
    this.rank = { generation: ++this.qbGen, ids: new Set(), page: 1 };
    const { rankFs: fs, rankFid: fid } = Panels;
    Object.assign(this.rank, { fs: fs || Panels.fsAll, fid });
    this.stopLive();
    this._vbData = null;
    this._qbSort = null;
    document.getElementById('qb-groups').classList.add('hidden');
    document.getElementById('qb-wrap').scrollTop = 0;
    document.getElementById('qb-table').textContent = '';
    document.getElementById('rank-more').hidden = true;
    document.getElementById('rank-status').textContent = '正在读取排行榜…';
    return this.loadRankPages(this.useLightQuotes() ? 1 : 10);
  },

  async loadRankPages(limit = 1) {
    const rank = this.rank;
    if (!rank || !rank.page || rank.loading || rank.generation !== this.qbGen || this.kind !== 'rank') return;
    const { ids, fs, fid } = rank;
    const current = () => rank.generation === this.qbGen && this.kind === 'rank';
    const hint = document.getElementById('rank-status');
    const more = document.getElementById('rank-more');
    const size = 100;
    rank.loading = true;
    more.disabled = true;
    hint.setAttribute('aria-busy', 'true');
    let failed = false;
    try {
      for (let count = 0; rank.page && count < limit; count++) {
        const page = rank.page;
        const response = await API.list(fs, fid, page, size, 1);
        if (!current()) return;
        if (response.code !== 0 || !Array.isArray(response.list)) throw new Error(response.msg || '榜单暂不可用');
        const rows = response.list.filter(row => {
          if (!row.f12) return false;
          const id = Panels.toSecid(row);
          if (ids.has(id)) return false;
          ids.add(id);
          return true;
        });
        const map = this.basicQuotes(rows);
        const newIds = rows.map(row => Panels.toSecid(row));
        if (!this._vbData && rows.length) {
          const key = { f3: 'pct', f6: 'amount', f8: 'turnover', f10: 'volRatio' }[fid] || 'pct';
          this._qbSort = { k: key, dir: -1 };
          this.renderWideBoard(newIds, map);
        } else if (rows.length) this.appendWideBoard(newIds, map);
        rank.sources ||= new Set();
        rank.sources.add(response.source || 'eastmoney');
        rank.partial ||= response.partial || rank.sources.size > 1;
        rank.stale ||= response.stale;
        const names = { eastmoney: '东方财富', skeleton: '行情缓存', tencent: '腾讯', sina: '新浪', xueqiu: '雪球', 'tx+xueqiu': '腾讯与雪球', 'sina+xueqiu': '新浪与雪球' };
        const sources = [...rank.sources].map(source => names[source]).filter(Boolean).join('、');
        rank.summary = ids.size ? `已显示 ${ids.size} 只${sources ? ' · ' + sources : ''}${rank.partial ? ' · 部分覆盖' : ''}${rank.stale ? ' · 较早缓存' : ''}`
          : (response.msg || '暂无排行榜数据');
        hint.textContent = rank.summary;
        if (Object.hasOwn(response, 'nextPage')) {
          rank.page = Number.isSafeInteger(response.nextPage) && response.nextPage > page ? response.nextPage : null;
        } else {
          rank.page = response.list.length >= size && page * size < response.total ? page + 1 : null;
        }
      }
    } catch (error) {
      if (!current()) return;
      failed = true;
      hint.textContent = rank.summary ? rank.summary + ' · 后续数据暂不可用' : error.message;
    } finally {
      if (current()) {
        rank.loading = false;
        hint.removeAttribute('aria-busy');
        more.disabled = false;
        more.hidden = !rank.page;
        more.textContent = failed ? '重试加载榜单' : '加载更多榜单';
      }
    }
  },

  // ===== 全A股行情：全市场（剔除退市/指数/债券），代码升序；虚拟滚动渲染 + IndexedDB 缓存 =====
  frozenW: 162,
  CACHE_EPOCH: 20261205,             // 列表现在保留缺少行情的有效证券
  CACHE_FRESH_MS: 3 * 60 * 1000,     // 缓存 3 分钟内视为新鲜：直接秒开，不发任何请求
  qbNextPage: 1, qbTotal: 0, qbSecids: [], qbLoading: false,
  qbComplete: false, qbSource: null, qbUniverseVersion: null, qbMembershipCoverage: 'partial',
  qbFails: 0, qbGen: 0, qbSnapshotStale: false, qbSnapshotRefreshing: false,

  async loadQuote(refresh = false) {
    const gen = ++this.qbGen;
    this.stopLive();
    this.qbNextPage = 1; this.qbTotal = 0; this.qbSecids = []; this.qbComplete = false;
    this.qbSource = null; this.qbUniverseVersion = null; this.qbMembershipCoverage = 'partial';
    this.qbFails = 0; this.qbLoading = false; this.qbSnapshotStale = false;
    this._qbSort = null;               // 重新加载恢复默认代码升序
    this._vbData = null;
    this.refreshSummary();
    const tb = document.getElementById('qb-table');
    document.getElementById('qb-groups').classList.add('hidden');
    if (this.useLightQuotes()) {
      tb.textContent = '';
      this.renderWideBoard([], {});
      await this.loadQuotePage();
      return;
    }

    // ① 本地缓存优先：命中即秒开，不必等网络
    let cached = null;
    try { cached = await AStockCache.readAll(); } catch (e) { cached = null; }
    if (gen !== this.qbGen) return;

    if (cached && cached.secids.length) {
      // 退市/长期无行情个股剔除（历史缓存里可能混有已退市股，如现价 0.00、名称含退/PT）
      const aliveSecids = cached.secids.filter(s => cached.map[s]?.status !== 'inactive');
      if (aliveSecids.length < cached.secids.length) {
        AStockCache.clear().catch(() => {});      // 清掉混有退市股的旧缓存，稍后走网络重拉
        cached = { secids: aliveSecids, map: cached.map, meta: null };
      }
      const age = Date.now() - ((cached.meta && cached.meta.updatedAt) || 0);
      // epoch 不匹配（服务端名单更新过，如摘牌股清理）→ 旧缓存作废，强制后台重拉
      const fresh = !!(!refresh && cached.meta?.complete && cached.meta.epoch === this.CACHE_EPOCH
        && ['authoritative', 'provider-complete', 'stale'].includes(cached.meta.membershipCoverage)
        && cached.meta.total === aliveSecids.length && age < this.CACHE_FRESH_MS);
      this.qbSecids = cached.secids.slice();
      this.qbTotal = cached.secids.length;
      this.qbMembershipCoverage = cached.meta?.membershipCoverage || 'partial';
      this.renderWideBoard(this.qbSecids, cached.map);
      if (fresh) {                       // 完整且新鲜：直接用缓存，零网络请求
        this.qbNextPage = null;
        this.qbComplete = true;
        this.updateMoreBtn();
        return;
      }
      // 不完整 / 已过期：先显示旧数据，后台静默重拉覆盖
      this.updateMoreBtn('显示本地缓存，正在后台刷新…');
    } else {
      tb.innerHTML = '<tbody><tr><td style="color:var(--dim);padding:14px">全A股加载中…（先显示基础行情，其余后台续载）</td></tr></tbody>';
    }

    // ② 服务端整页快照：盘中(10:05)/盘后(15:35)定时预热，一次请求拉全表。
    //    快照新鲜 → 直接完成；陈旧 → 先整页渲染，后台原位刷新行情（不闪屏、不缩行）。
    try {
      const snap = await API.qbSnapshot();
      if (gen === this.qbGen && snap && snap.code === 0 && Array.isArray(snap.secids) && snap.secids.length > 100) {
        this.qbSecids = snap.secids;
        this.qbTotal = snap.total || snap.secids.length;
        this.qbUniverseVersion = snap.universeCapturedAt || null;
        this.qbMembershipCoverage = snap.membershipCoverage || (snap.universeComplete ? 'provider-complete' : 'partial');
        this.renderWideBoard(this.qbSecids, snap.rows || {});
        if (snap.complete === true && !refresh) {
          this.qbNextPage = null;
          this.qbComplete = true;
          if (!snap.fresh) {
            this.qbSnapshotStale = true;
            this.updateMoreBtn('快照非最新，后台刷新行情…');
            void this.refreshSnapshotQuotes(gen);
            return;
          }
          this.updateMoreBtn();
          void this.persistSnapshotCache();
          return;
        }
        this.updateMoreBtn('显示旧快照，正在核对行情覆盖…');
      }
    } catch (e) { /* 快照不可用 → 走下方分页网络路径 */ }

    // ③ 网络拉取（无快照 / 快照请求失败时的兜底）
    if (gen === this.qbGen && await this.loadQuotePage() && gen === this.qbGen) void this.autoLoadMore(gen);
  },

  // 把整页数据写入 IndexedDB（分批 + 标记完整），后续 3 分钟内的进入直接读缓存秒开
  async persistSnapshotCache() {
    if (!this.qbComplete || !this.qbSecids.length || !this._vbData) return;
    try {
      await AStockCache.replace(this.qbSecids, this._vbData.map, this.CACHE_EPOCH, this.qbMembershipCoverage);
    } catch (e) { /* 缓存写失败不影响展示 */ }
  },

  // 快照非最新时的原位刷新：分批拉 watchlist-ex（4 路并发），合并进当前表——
  // 全程不重建表格、不闪屏；完成后重建 IndexedDB 缓存。可视行另有 5 秒实时刷新兜底。
  async refreshSnapshotQuotes(gen) {
    if (App.view !== 'quote' || this.kind !== 'quote' || this.qbSnapshotRefreshing) return;
    this.qbSnapshotRefreshing = true;
    const ids = this.qbSecids.slice();
    const chunks = [];
    for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
    const visible = this._vbWin || {};
    const priority = new Set(ids.slice(Math.max(0, visible.start || 0), Math.min(ids.length, visible.end || 0)));
    if (this.activeSecid && ids.includes(this.activeSecid)) priority.add(this.activeSecid);
    const queue = this.orderBackgroundChunks(chunks, priority);
    let done = 0;
    const worker = async () => {
      for (;;) {
        const ch = queue.shift();
        if (!ch || gen !== this.qbGen || App.view !== 'quote' || this.kind !== 'quote') return;
        try {
          const j = await API.watchlistEx(ch.join(','));
          if (gen === this.qbGen && App.view === 'quote' && this.kind === 'quote' && j.code === 0 && j.map && this._vbData) {
            Object.assign(this._vbData.map, j.map);
            done++;
            if (done % 10 === 0) this.vbRender(true);   // 每 10 批刷新一次可视窗口
          }
        } catch (e) { /* 单批失败忽略 */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (gen !== this.qbGen || App.view !== 'quote' || this.kind !== 'quote') { this.qbSnapshotRefreshing = false; return; }
    if (this._vbData) this.vbRender(true);
    void this.persistSnapshotCache();
    this.updateMoreBtn();
    this.qbSnapshotStale = false;
    this.qbSnapshotRefreshing = false;
  },

  orderBackgroundChunks(chunks, priority) {
    const wanted = priority instanceof Set ? priority : new Set(priority || []);
    return chunks.map((chunk, index) => ({ chunk, index, score: chunk.reduce((count, secid) => count + (wanted.has(secid) ? 1 : 0), 0) }))
      .sort((a, b) => b.score - a.score || a.index - b.index).map(item => item.chunk);
  },

  resumeBackground() {
    if (App.view !== 'quote' || this.kind !== 'quote') return;
    if (this.qbSnapshotStale && this.qbComplete) void this.refreshSnapshotQuotes(this.qbGen);
    else if (this.qbNextPage != null && !this.qbAutoGen) void this.autoLoadMore(this.qbGen);
  },

  // 分页基础行情直接渲染。扩展字段由 enrichQuotePage 合并。
  // 名单状态决定是否保留证券，行情缺失只影响价格显示。
  async fetchQuotePage(page) {
    const result = await API.list(Panels.fsAll, 'f12', page, 100, 0, page > 1 ? this.qbUniverseVersion : null);
    if (result.code !== 0) throw new Error(result.msg || '基础行情暂不可用');
    const list = result.list || [];
    const total = result.total || 0;
    const progress = result.pagination ?? {
      source: result.source || 'unknown',
      nextPage: list.length && (!total || page * 100 < total) ? page + 1 : null,
      complete: false,
    };
    if (!list.length && !result.pagination) throw new Error('list empty');
    if (page > 1 && (progress.source !== this.qbSource ||
      (progress.source === 'eastmoney' && total !== this.qbTotal) ||
      (this.qbUniverseVersion && progress.version !== this.qbUniverseVersion))) throw new Error('行情名单变更');
    const isA = s => s.f13 === 1 ? /^(60|68)/.test(s.f12) : /^(00|30|43|83|87|92)/.test(s.f12);
    const keep = list.filter(s => isA(s) && s.status !== 'inactive');
    const seen = new Set(); const secids = [];
    keep.forEach(s => {
      const id = (s.f13 === 1 ? '1.' : '0.') + s.f12;
      if (!seen.has(id)) { seen.add(id); secids.push(id); }
    });
    return { secids, total, map: this.basicQuotes(keep), progress };
  },

  async enrichQuotePage(secids, generation) {
    const board = this._vbData;
    const run = async () => {
      if (generation !== this.qbGen || board !== this._vbData || this.kind !== 'quote') return;
      const quotes = await this.fetchQuotes(secids);
      if (generation !== this.qbGen || board !== this._vbData || this.kind !== 'quote') return;
      for (const id of secids) {
        if (!quotes[id]) continue;
        const present = Object.fromEntries(Object.entries(quotes[id]).filter(([, value]) => value != null && value !== '-'));
        if (present.price != null && !(Number(present.price) > 0)) present.price = null;
        board.map[id] = { ...board.map[id], ...present };
      }
      if (this._qbSort) { this.applyQbSort(); this.vbRender(true); }
      else this.patchVisibleRows(secids, board.map);
      if (this.kind === 'quote') this.updateMoreBtn();
    };
    board.enrichment = (board.enrichment || Promise.resolve()).then(run);
    await board.enrichment;
  },

  basicQuotes(list) {
    return Object.fromEntries(list.map(stock => {
      const quote = {
        code: stock.f12,
        name: stock.f14,
        status: stock.status || 'active',
        price: Number(stock.f2) > 0 ? stock.f2 : null,
        pct: stock.f3,
      };
      for (const [name, field] of [['amount', 'f6'], ['turnover', 'f8'], ['volRatio', 'f10']]) {
        if (stock[field] != null && stock[field] !== '-') quote[name] = stock[field];
      }
      return [Panels.toSecid(stock), quote];
    }));
  },

  async fetchBasicQuotes(secids) {
    const rows = [];
    for (let start = 0; start < secids.length; start += 50) {
      const batch = secids.slice(start, start + 50);
      const result = await API.ulist(batch.join(','), 'f2,f3,f6,f8,f10,f12,f13,f14');
      if (result.code === 0) rows.push(...(result.list || []));
    }
    return this.basicQuotes(rows);
  },

  async loadQuotePage() {
    if (this.qbLoading || this.kind !== 'quote' || this.qbNextPage == null) return false;
    const generation = this.qbGen;
    const page = this.qbNextPage;
    this.qbLoading = true;
    this.updateMoreBtn('正在加载行情…');
    try {
      const r = await this.fetchQuotePage(page);
      if (generation !== this.qbGen) return false;
      const have = new Set(page === 1 ? [] : this.qbSecids);
      const add = r.secids.filter(s => !have.has(s));
      this.qbTotal = r.total || this.qbTotal;
      this.qbNextPage = r.progress.nextPage;
      this.qbComplete = r.progress.complete === true && this.qbNextPage == null;
      this.qbSource = r.progress.source;
      this.qbUniverseVersion = r.progress.version || this.qbUniverseVersion;
      this.qbMembershipCoverage = r.membershipCoverage || (r.progress.complete ? 'provider-complete' : 'partial');
      this.qbFails = 0;
      if (page === 1) {
        this.qbSecids = add;
        this.renderWideBoard(add, r.map);
      } else if (add.length) {
        this.qbSecids = this.qbSecids.concat(add);
        this.appendWideBoard(add, r.map);
      }
      if (add.length && !this.useLightQuotes()) void this.enrichQuotePage(add, generation);
      if (this.qbComplete && !this.useLightQuotes()) await this.persistSnapshotCache();
      if (generation !== this.qbGen) return false;
      this.updateMoreBtn();
      return true;
    } catch (e) {
      if (generation !== this.qbGen) return false;
      this.qbFails++;
      this.updateMoreBtn(this.qbSecids.length ? '行情暂未加载完 · 点击重试' : '基础行情暂不可用 · 点击重试', false);
      return false;
    } finally {
      if (generation === this.qbGen) this.qbLoading = false;
    }
  },

  // 后台自动分批加载：正常每轮 800ms，限流时渐进退避（4s→…→30s 封顶）直到拉完
  async autoLoadMore(gen) {
    if (this.qbAutoGen === gen) return;
    this.qbAutoGen = gen;
    try {
      for (;;) {
        if (gen !== this.qbGen || App.view !== 'quote' || this.kind !== 'quote') return;   // 已切视图 / 重新加载
        if (this.qbNextPage == null || this.qbFails >= 3) return;
        if (this.qbLoading) { await new Promise(r => setTimeout(r, 300)); continue; }
        const ok = await this.loadQuotePage();
        const delay = ok ? 800 : Math.min(4000 * (this.qbFails || 1), 30000);
        await new Promise(r => setTimeout(r, delay));
      }
    } finally {
      if (this.qbAutoGen === gen) this.qbAutoGen = null;
    }
  },

  // ===== 可见行实时刷新：每 5 秒只拉屏幕上这几十只的行情（1 个请求），滚动到哪刷到哪 =====
  // 为什么不刷全表：5221 只整表重拉 = 54 页请求，既慢又容易被数据源限流；而人眼只看得见屏幕内这些行。
  LIVE_MS: 5000,
  _liveTimer: null,
  _liveBusy: false,

  startLive() {
    this.stopLive();
    if (App.view !== 'quote') return;
    this._liveTimer = setInterval(() => this.liveTick(), this.LIVE_MS);
  },
  stopLive() {
    if (this._liveTimer) { clearInterval(this._liveTimer); this._liveTimer = null; }
  },

  // A 股交易时段：周一~周五 9:15-11:30 / 13:00-15:00（其余时间行情静止，不必空耗请求）
  isTradingTime() {
    const d = new Date();
    const wd = d.getDay();
    if (wd === 0 || wd === 6) return false;
    const t = d.getHours() * 60 + d.getMinutes();
    return (t >= 555 && t <= 690) || (t >= 780 && t <= 900);
  },

  async liveTick() {
    if (App.view !== 'quote' || this.kind !== 'quote' || !this._vbData || this._liveBusy) return;
    if (document.visibilityState !== 'visible') return;
    if (!this.isTradingTime()) return;
    const d = this._vbData, w = this._vbWin || {};
    const from = Math.max(0, w.start || 0);
    const to = Math.min(d.secids.length, w.end || 0);
    const slice = d.secids.slice(from, to);
    if (!slice.length || slice.length > 50) return;   // /api/watchlist-ex 单请求上限 50 只
    this._liveBusy = true;
    try {
      const compact = this.useLightQuotes();
      const j = compact ? await API.ulist(slice.join(','), 'f2,f3,f6,f8,f10,f12,f13,f14') : await API.watchlistEx(slice.join(','));
      if (!j || j.code !== 0) return;
      const quotes = compact ? this.basicQuotes(j.list || []) : j.map;
      if (!quotes) return;
      if (App.view !== 'quote' || this.kind !== 'quote' || this._vbData !== d) return;   // 期间已切视图 / 重新加载
      for (const id of Object.keys(quotes)) Object.assign(d.map[id] ||= {}, quotes[id]);
      this.refreshSummary();
      this.patchVisibleRows(slice.filter(id => quotes[id]), d.map);
      this.updateMoreBtn();
    } catch (e) { /* 静默失败，下一轮再试 */ }
    finally { this._liveBusy = false; }
  },

  // 只替换行内单元格，不重建 <tr>：不丢失 hover、选中态与滚动位置，也不闪屏
  patchVisibleRows(secids, map) {
    const body = document.getElementById('qb-vb-body');
    const cols = this._qbCols;
    if (!body || !cols) return;
    const want = new Set(secids);
    body.querySelectorAll('tr[data-secid]').forEach(tr => {
      const id = tr.dataset.secid;
      if (!want.has(id) || !map[id]) return;
      const dd = wlDerive(map[id]);
      const focus = tr.contains(document.activeElement) && this.rowFocus();
      tr.innerHTML = cols.map(c => this.wideCell(c, dd, id)).join('');
      if (focus) this.restoreRowFocus(focus);
    });
  },

  updateMoreBtn(text, disabled = Boolean(text)) {
    const bar = document.getElementById('qb-groups');
    if (!bar || this.kind !== 'quote') return;
    let btn = bar.querySelector('#qb-more');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'qb-more';
      btn.addEventListener('click', () => {
        if (this.qbLoading) return;
        if (this.qbNextPage == null || this.qbFails >= 3) {
          void this.loadQuote(true);
        } else if (this.useLightQuotes()) {
          void this.loadQuotePage();
        } else {
          const generation = this.qbGen;
          void this.loadQuotePage().then(ok => {
            if (ok && generation === this.qbGen && this.qbNextPage != null) void this.autoLoadMore(generation);
          });
        }
      });
      bar.appendChild(btn);
    }
    let coverage = bar.querySelector('#qb-coverage');
    if (!coverage) {
      coverage = document.createElement('span');
      coverage.id = 'qb-coverage';
      coverage.setAttribute('role', 'status');
      bar.insertBefore(coverage, btn);
    }
    const coverageLabel = {
      authoritative: '权威名册已核验',
      'provider-complete': '公开来源分页已校验',
      stale: '名单缓存陈旧',
      partial: '名单覆盖未确认',
    }[this.qbMembershipCoverage] || '名单覆盖未知';
    const loaded = this.qbSecids.length;
    const available = Object.values(this._vbData?.map || {}).filter(row => Number(row.price) > 0).length;
    coverage.textContent = `名单 ${coverageLabel} · 报价可用 ${available}/${loaded}${this.qbComplete ? '' : '（已载入）'}`;
    bar.classList.remove('hidden');
    btn.classList.remove('hidden');
    const shown = this.qbSecids.length;
    if (text) { btn.textContent = text; btn.disabled = disabled; return; }
    if (this.qbNextPage == null) {
      btn.textContent = this.qbComplete ? `已加载全部 ${shown} 只 · 点击刷新` : `部分行情 · 已显示 ${shown} 只 · 点击重试`;
      btn.disabled = false;
      return;
    }
    btn.textContent = this.useLightQuotes() ? `加载更多 · 已显示 ${shown} 只` : `后台自动加载中… 已显示 ${shown} 只`;
    btn.disabled = false;
  },

  // ===== 板块列表：行业 / 概念 / 地区（7 列 + 表头点击排序）=====
  // 数据源东财（服务端回落新浪时 up/flat/down 为 null 显示 --）
  SECTOR_COLS: [
    { k: 'name',   label: '板块名称', text: true, w: '21%' },
    { k: 'pct',    label: '涨跌幅',   w: '10%' },
    { k: 'count',  label: '总家数',   w: '9%' },
    { k: 'up',     label: '上涨家数', w: '11%' },
    { k: 'flat',   label: '平盘家数', w: '11%' },
    { k: 'down',   label: '下跌家数', w: '11%' },
    { k: 'leader', label: '领涨股',   text: true, w: '27%' }
  ],

  async loadSector(type) {
    const gen = (this._sectorGen = (this._sectorGen || 0) + 1);   // 代际标记：快速切换标签时丢弃旧请求结果
    this._sectorKind = type;
    this._sectorType = type;
    if (this.kind === 'rank') this.restoreQuoteTable();
    this.kind = 'sector';
    this.refreshSummary();
    document.getElementById('quote-heading').textContent = '板块列表';
    // 同步子标签高亮（行业 / 概念 / 地区）
    document.querySelectorAll('#qb-subtabs button[data-stype]').forEach(b =>
      b.classList.toggle('active', b.dataset.stype === type));
    this._vbData = null;   // 板块列表视图：退出虚拟滚动状态
    this.stopLive();
    this._sectorSort = null;
    const tb = document.getElementById('qb-table');
    tb.innerHTML = '<tbody><tr><td style="color:var(--dim);padding:14px">板块加载中…</td></tr></tbody>';
    document.getElementById('qb-groups').classList.add('hidden');
    let j;
    try { j = await API.sectors(type); }
    catch (e) { j = { code: 1, list: [] }; }   // 请求异常（如服务重启瞬间）也走同一错误分支
    if (gen !== this._sectorGen || this.kind !== 'sector') return;
    if (j.code !== 0 || !j.list.length) {
      tb.innerHTML = `<tbody><tr><td style="color:var(--dim);padding:14px">${j.msg || '板块数据不可用'}，<a href="#" id="qb-sector-retry" style="color:var(--accent)">点击重试</a></td></tr></tbody>`;
      const rb = document.getElementById('qb-sector-retry');
      if (rb) rb.onclick = ev => { ev.preventDefault(); this.loadSector(this._sectorType || 'industry'); };
      return;
    }
    this._sectorRows = j.list.slice();     // 服务端已按涨跌幅降序
    this.applyFreeze([], 0);   // 板块列表恢复默认冻结（前 2 列由静态 CSS 控制）
    this.renderSectorList();
  },

  renderSectorList() {
    const cols = this.SECTOR_COLS;
    const list = (this._sectorRows || []).slice();
    const s = this._sectorSort;
    if (s) {
      const col = cols.find(c => c.k === s.k);
      const val = x => {
        const v = s.k === 'leader' ? (x.leader && x.leader.name) : x[s.k];
        if (v == null || v === '') return null;
        if (col.text) return String(v);
        const n = Number(v);
        return isNaN(n) ? null : n;
      };
      list.sort((a, b) => {
        const va = val(a), vb = val(b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1;          // 无值沉底
        if (vb == null) return -1;
        const r = col.text ? va.localeCompare(vb, 'zh') : (va - vb);
        return r * s.dir;
      });
    }
    const head = cols.map(c => {
      const on = s && s.k === c.k;
      const ar = on ? (s.dir === 1 ? ' ▲' : ' ▼') : '';
      return `<th data-skey="${c.k}" class="${on ? 'qb-sorted' : ''}" style="width:${c.w}" title="${c.label}（点击排序）">${c.label}${ar}</th>`;
    }).join('');
    const rows = list.map(x => {
      const l = x.leader;
      const sectorValue = value => value == null ? '暂无数据' : value;
      return `<tr data-bk="${x.code}" data-name="${x.name}">
        <td class="wl-name">${x.name}</td>
        <td class="num ${cls(x.pct)}">${fmtPct(x.pct)}</td>
        <td class="num">${sectorValue(x.count)}</td>
        <td class="num up-n">${sectorValue(x.up)}</td>
        <td class="num flat-n">${sectorValue(x.flat)}</td>
        <td class="num down-n">${sectorValue(x.down)}</td>
        <td class="wl-name lstock">${l ? `${l.name} ${fmtPct(l.pct)}` : '暂无数据'}</td>
      </tr>`;
    }).join('');
    const tb = document.getElementById('qb-table');
    tb.style.tableLayout = 'fixed';
    tb.style.width = '100%';
    tb.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${rows}</tbody>`;
    tb.querySelectorAll('th[data-skey]').forEach(th => {
      th.addEventListener('click', () => this.onSectorSort(th.dataset.skey));
    });
    tb.querySelectorAll('tr[data-bk]').forEach(tr => {
      tr.addEventListener('click', () => this.openSector(tr.dataset.bk, tr.dataset.name));
    });
  },

  // 同全A股一致的交互：同列再点切换方向；文本列默认升序、数值列默认降序
  onSectorSort(k) {
    const cur = this._sectorSort;
    if (cur && cur.k === k) this._sectorSort = { k, dir: -cur.dir };
    else {
      const col = this.SECTOR_COLS.find(c => c.k === k);
      this._sectorSort = { k, dir: col && col.text ? 1 : -1 };
    }
    this.renderSectorList();
  },

  // ===== 板块成分股：进入该板块，列出其全部成分股（仍走 142 列超宽表）=====
  async openSector(bk, name) {
    if (typeof NavHistory !== 'undefined') NavHistory.push();
    this.sectorBk = bk;          // 记住板块代码，供 ESC 回退恢复
    const discussion = document.getElementById('qb-board-community');
    const hasDiscussion = this._sectorType === 'industry' || this._sectorType === 'region';
    discussion.classList.toggle('hidden', !hasDiscussion);
    if (hasDiscussion) {
      discussion.href = '/community/?' + new URLSearchParams({ scope: this._sectorType, key: bk, name });
    }
    if (this.kind === 'rank') this.restoreQuoteTable();
    this.kind = 'sectorStocks';
    this.refreshSummary();
    document.getElementById('quote-heading').textContent = name || '地区成分股';
    this.sectorName = name;
    this.stopLive();
    const generation = ++this.qbGen;
    // 顶部标签高亮「板块」，回到行情表视图（可从个股分析页的板块卡片直接跳入）
    document.querySelectorAll('#qb-tabs button[data-kind]').forEach(b =>
      b.classList.toggle('active', b.dataset.kind === 'sector'));
    document.querySelectorAll('#qb-subtabs button[data-stype]').forEach(b =>
      b.classList.toggle('active', b.dataset.stype === (this._sectorType || 'industry')));
    document.getElementById('qb-subtabs').classList.remove('hidden');
    this.showTable();
    const tb = document.getElementById('qb-table');
    tb.innerHTML = `<tbody><tr><td style="color:var(--dim);padding:14px">「${name}」成分股加载中…</td></tr></tbody>`;
    const back = document.getElementById('qb-back');
    back.classList.remove('hidden');
    back.textContent = bk === this.marketRegion ? '← 返回市场概览' : '← 返回板块列表';
    document.getElementById('qb-hint').textContent = `当前板块：${name} · 点击个股进入「个股分析」`;
    try {
      const j = await API.sectorStocks(bk);
      if (generation !== this.qbGen || this.kind !== 'sectorStocks') return;
      if (j.code !== 0 || !j.list || !j.list.length) {
        const msg = j.code === 0 ? '暂无成分股。' : '成分股加载失败。';
        tb.innerHTML = `<tbody><tr><td style="color:var(--dim);padding:14px">${msg}，<a href="#" id="qb-ss-retry" style="color:var(--accent)">点击重试</a></td></tr></tbody>`;
        const rb = document.getElementById('qb-ss-retry');
        if (rb) rb.onclick = ev => { ev.preventDefault(); this.openSector(bk, name); };
        return;
      }
      const secids = j.list.map(s => (s.symbol && s.symbol.startsWith('sh') ? '1.' : '0.') + s.code);
      // 缓存里的行情只在足够新时先显示；超过 2 小时就留空（避免把隔夜价当现价展示），2 秒后由实时数据填上
      const useCachedPx = j.cachedAge == null || j.cachedAge <= 120;
      const base = {};
      j.list.forEach(s => {
        const secid = (s.symbol && s.symbol.startsWith('sh') ? '1.' : '0.') + s.code;
        base[secid] = useCachedPx
          ? { code: s.code, name: s.name, price: s.price, pct: s.pct, amount: s.amount }
          : { code: s.code, name: s.name };
      });
      // ① 先出表：直接用本地缓存的成分股名单 + 缓存行情渲染（接口已缓存优先，全程毫秒级）
      this.renderWideBoard(secids, base);
      const hintEl = document.getElementById('qb-hint');
      const listStatus = `当前板块：${name} · ${j.list.length} 只${j.partial ? ' · 名单部分加载' : ''}`;
      if (hintEl) hintEl.textContent = listStatus + ' · 行情补全中…';
      // ② 再补全：142 列实时字段后台加载（分笔/财务/K线派生，1~3s），
      //    完成后原地合并重绘（不重建表头、不重置滚动、保留用户排序），避免「点了要等几秒才出表」
      const quotes = this.useLightQuotes() ? this.fetchBasicQuotes(secids) : this.fetchQuotes(secids);
      quotes.then(map => {
        if (generation !== this.qbGen || this.kind !== 'sectorStocks') return;
        const d = this._vbData;
        if (!d) return;
        Object.assign(d.map, map);
        if (this._qbSort) this.applyQbSort();
        this.vbRender(true);
        const missing = secids.some(id => !(d.map[id]?.price > 0));
        if (hintEl) hintEl.textContent = listStatus + (missing ? ' · 部分报价暂缺' : '') + ' · 点击个股进入「个股分析」';
      }).catch(() => {});
    } catch (e) {
      if (generation === this.qbGen && this.kind === 'sectorStocks') {
        tb.innerHTML = '<tbody><tr><td style="color:var(--dim);padding:14px">成分股加载失败</td></tr></tbody>';
      }
    }
  },

  // ===== 通用超宽表（142 列，前 4 列代码/名称/涨幅/现价冻结；虚拟滚动：DOM 只保留可视区附近的行）=====
  // 关键：5000+ 行 × 139 列若全量渲染 ≈ 70 万单元格，渲染进程必然 OOM；
  //       虚拟滚动后 DOM 行数恒定在 ~34 行，节点数 1.5 万、JS 堆 ~25MB，与数据量无关。
  renderWideBoard(secids, map) {
    const priority = ['code', 'name', 'price', 'pct', 'amount', 'chg', 'turnover'];
    const fields = WL_COLS.filter(c => !['selfDate', 'selfPrice', 'selfReturn'].includes(c.k));
    const cols = [...priority.flatMap(key => fields.filter(col => col.k === key)), ...fields.filter(col => !priority.includes(col.k))];
    this._qbCols = cols;
    this._vbData = { secids: secids.slice(), map: map || {}, cols };
    this._vbWin = { start: -1, end: -1 };
    this._vbCalibrated = false;
    this.applyFreeze(cols, matchMedia('(max-width: 760px)').matches ? 2 : 4);
    const totalW = cols.reduce((s, c) => s + wlColWidth(c), 0);
    const tb = document.getElementById('qb-table');
    tb.style.tableLayout = 'fixed';
    tb.style.width = totalW + 'px';
    tb.innerHTML = `<thead><tr>${this.headHtml(cols)}</tr></thead><tbody id="qb-vb-body"></tbody>`;
    this.bindQbDelegation(tb);
    this.buildGroups();
    if (this._qbSort) this.applyQbSort();   // 重新加载后维持用户所选排序
    this.vbRender(true);
    this.refreshSummary();
    if (this.kind === 'quote') this.startLive();   // 全A股表：开启可见行实时刷新
    else this.stopLive();
  },

  // 表头行 HTML：带排序状态箭头；th 可点击排序
  headHtml(cols) {
    const s = this._qbSort;
    return cols.map((c, i) => {
      const gs = cols[i - 1]?.g !== c.g ? ` data-gstart="${c.g}"` : '';
      const w = wlColWidth(c);
      const on = s && s.k === c.k;
      const ar = on ? (s.dir === 1 ? ' ▲' : ' ▼') : '';
      const sort = on ? ` aria-sort="${s.dir === 1 ? 'ascending' : 'descending'}"` : '';
      return `<th scope="col" data-sort="${c.k}" data-g="${c.g}"${gs}${sort} class="${on ? 'qb-sorted' : ''}" style="width:${w}px;min-width:${w}px;max-width:${w}px"><button type="button">${c.label}${ar}</button></th>`;
    }).join('');
  },

  // ===== 全列排序：点击表头即按该列重排（数据已在内存，重排是纯内存操作）=====
  // 同列再点切换升降序；新列默认：文本列（代码/名称）升序、数值列降序（涨幅榜习惯）
  onSortClick(k) {
    const cur = this._qbSort;
    if (cur && cur.k === k) this._qbSort = { k, dir: -cur.dir };
    else {
      const col = (this._qbCols || []).find(c => c.k === k);
      const isText = col && (col.fmt === 'name' || col.fmt === 'code');
      this._qbSort = { k, dir: isText ? 1 : -1 };
    }
    this.applyQbSort();
    this.vbRender(true);
    // 只更新表头箭头（thead 不重建，滚动位置与数据都保留）
    const thead = document.querySelector('#qb-table thead tr');
    if (thead) thead.innerHTML = this.headHtml(this._qbCols);
    const wrap = document.getElementById('qb-wrap');
    if (wrap) wrap.scrollTop = 0;    // 排序后回到首行
  },

  // 对 _vbData.secids 按当前排序列重排（无值行始终沉底，与方向无关）
  applyQbSort() {
    const d = this._vbData;
    if (!d || !this._qbSort) return;
    const { k, dir } = this._qbSort;
    const col = d.cols.find(c => c.k === k);
    const isText = col && (col.fmt === 'name' || col.fmt === 'code');
    const cache = new Map();
    const val = secid => {
      if (cache.has(secid)) return cache.get(secid);
      const x = wlDerive(d.map[secid] || {});
      const v = x[k];
      let r;
      if (v == null || v === '-' || v === '') r = null;
      else if (isText) r = String(v);
      else {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
        r = isNaN(n) ? null : n;
      }
      cache.set(secid, r);
      return r;
    };
    const arr = d.secids.slice();
    const idx = new Map(arr.map((s, i) => [s, i]));
    arr.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return idx.get(a) - idx.get(b);
      if (va == null) return 1;
      if (vb == null) return -1;
      const r = isText ? va.localeCompare(vb, 'zh') : (va - vb);
      return r * dir || idx.get(a) - idx.get(b);
    });
    d.secids = arr;
  },

  // 追加数据（后台自动加载）：只扩充内存数组并重渲染窗口，DOM 行数不增长
  appendWideBoard(add, map) {
    const d = this._vbData; if (!d) return;
    Object.assign(d.map, map || {});
    d.secids = d.secids.concat(add);
    if (this._qbSort) this.applyQbSort();   // 用户已选排序列：新数据并入后重新排序
    this.vbRender(true);
  },

  // 虚拟滚动：按 scrollTop 算可视窗口，上下用等高占位行撑起总高度
  vbRender(force) {
    const d = this._vbData; if (!d || !d.secids.length) return;
    const wrap = document.getElementById('qb-wrap');
    const body = document.getElementById('qb-vb-body');
    if (!wrap || !body) return;
    const total = d.secids.length;
    const rowH = this._vbRowH || 30;
    const tbodyTop = body.getBoundingClientRect().top - wrap.getBoundingClientRect().top + wrap.scrollTop;
    const viewTop = Math.max(0, wrap.scrollTop - tbodyTop);
    const BUF = 12;
    const start = Math.max(0, Math.floor(viewTop / rowH) - BUF);
    const end = Math.min(total, Math.ceil((viewTop + wrap.clientHeight) / rowH) + BUF);
    if (!force && start === this._vbWin.start && end === this._vbWin.end) return;
    this._vbWin = { start, end };
    const nCols = d.cols.length;
    const focus = this.rowFocus();
    body.innerHTML =
      (start > 0 ? `<tr class="vb-pad"><td colspan="${nCols}" style="height:${start * rowH}px;padding:0;border:0"></td></tr>` : '')
      + this.wideRowsHtml(d.secids.slice(start, end), d.map, d.cols)
      + (end < total ? `<tr class="vb-pad"><td colspan="${nCols}" style="height:${(total - end) * rowH}px;padding:0;border:0"></td></tr>` : '');
    this.restoreRowFocus(focus);
    // 首次渲染后用真实行高校准（nowrap 保证每行等高）
    if (!this._vbCalibrated) {
      const r0 = body.querySelector('tr[data-secid]');
      if (r0 && r0.offsetHeight > 10) {
        this._vbCalibrated = true;
        if (Math.abs(r0.offsetHeight - rowH) > 0.5) {
          this._vbRowH = r0.offsetHeight;
          this.vbRender(true);
        }
      }
    }
  },

  // 滚动 → rAF 调度重渲染（避免每次 scroll 都重排）
  vbSchedule() {
    if (this._vbRAF) return;
    this._vbRAF = requestAnimationFrame(() => { this._vbRAF = null; this.vbRender(); });
  },

  // 事件委托：绑定一次表格（数据重渲染后无需重复绑事件）
  bindQbDelegation(tb) {
    if (tb._vbDelegated) return;
    tb._vbDelegated = true;
    tb.addEventListener('click', e => {
      const th = e.target.closest('th[data-sort]');
      if (th && tb.contains(th)) {
        const focused = th.contains(document.activeElement);
        this.onSortClick(th.dataset.sort);
        if (focused) tb.querySelector(`th[data-sort="${th.dataset.sort}"] button`)?.focus({ preventScroll: true });
        return;
      }
      const tr = e.target.closest('tr[data-secid]');
      if (!tr || !tb.contains(tr)) return;
      const action = e.target.closest('.quote-row-actions');
      if (action) {
        const box = action.getBoundingClientRect();
        this.showMenu(tr.dataset.secid, tr.dataset.name || '', box.left, box.bottom,
          { secid: tr.dataset.secid, target: '.quote-row-actions' });
        return;
      }
      if (e.target.closest('a') && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
      e.preventDefault();
      enterAnalysis(tr.dataset.secid, tr.dataset.name || '');
    });
    tb.addEventListener('dblclick', e => {
      if (e.target.closest('.quote-row-actions')) return;
      const tr = e.target.closest('tr[data-secid]');
      if (!tr) return;
      e.preventDefault(); e.stopPropagation();
      enterAnalysis(tr.dataset.secid, tr.dataset.name || '', { trends: true });
    });
    tb.addEventListener('contextmenu', e => {
      const tr = e.target.closest('tr[data-secid]');
      if (!tr) return;
      e.preventDefault();
      this.showMenu(tr.dataset.secid, tr.dataset.name || '', e.clientX, e.clientY, this.rowFocus());
    });
  },

  rowFocus() {
    const active = document.activeElement;
    const row = active?.closest('#qb-vb-body tr[data-secid]');
    if (!row) return null;
    const target = active.matches('.quote-row-actions') ? '.quote-row-actions' : '.quote-stock-link';
    return { secid: row.dataset.secid, target };
  },

  restoreRowFocus(focus) {
    if (!focus) return;
    document.querySelector(`#qb-vb-body tr[data-secid="${CSS.escape(focus.secid)}"] ${focus.target}`)?.focus({ preventScroll: true });
  },

  wideRowsHtml(secids, map, cols) {
    return secids.map(secid => {
      const d = wlDerive(map[secid] || {});
      const cells = cols.map(c => this.wideCell(c, d, secid)).join('');
      const nm = this.escapeCell(d.name || secid.split('.')[1]);
      return `<tr data-secid="${secid}" data-name="${nm}" class="${secid === App.secid ? 'active' : ''}">${cells}</tr>`;
    }).join('');
  },

  escapeCell(value) {
    return String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
  },

  // 冻结列样式：按实际列宽计算 sticky 偏移，动态注入覆盖静态 CSS
  applyFreeze(cols, n) {
    const lefts = []; let acc = 0;
    for (let i = 0; i < n && i < cols.length; i++) { lefts.push(acc); acc += wlColWidth(cols[i]); }
    this.frozenW = n > 0 ? acc : 162;
    let css = '';
    lefts.forEach((l, i) => {
      css += `#qb-table th:nth-child(${i + 1}),#qb-table td:nth-child(${i + 1}){position:sticky;left:${l}px;z-index:2;background:var(--panel);}`;
    });
    if (n > 0) {
      css += `#qb-table thead th:nth-child(-n+${n}){z-index:4;background:var(--panel2);}`;
      css += `#qb-table tbody tr:nth-child(even):not(.vb-pad) td:nth-child(-n+${n}){background:#171e29;}`;
      css += `#qb-table tbody tr:hover:not(.vb-pad) td:nth-child(-n+${n}){background:var(--panel2);}`;
      css += `#qb-table tbody tr.active td:nth-child(-n+${n}){background:#23314a;}`;
    }
    let st = document.getElementById('qb-freeze-style');
    if (!st) { st = document.createElement('style'); st.id = 'qb-freeze-style'; document.head.appendChild(st); }
    st.textContent = css;
  },

  wideCell(c, d, secid) {
    if (c.fmt === 'code') return `<td class="num wl-code-cell">${d.code || secid.split('.')[1]}</td>`;
    if (c.fmt === 'name') {
      const name = this.escapeCell(d.name || d.code || secid.split('.')[1] || '--');
      const path = location.pathname === '/' ? '/' : '/terminal/';
      return `<td class="wl-name wl-name-cell"><a class="quote-stock-link" href="${path}?secid=${encodeURIComponent(secid)}">${name}</a><button type="button" class="quote-row-actions" aria-label="${name}的操作" aria-controls="qb-menu"><svg class="tool-icon" aria-hidden="true"><use href="/icons/navigation.svg#ellipsis"></use></svg></button></td>`;
    }
    const r = App.wlFmt.call(App, c, d);
    return `<td class="num ${r.cls}" title="${r.text}">${r.text}</td>`;
  },

  // ===== 栏目分组导航（与左侧自选股一致：点组名横向滚动到该组首列）=====
  buildGroups() {
    const bar = document.getElementById('qb-groups');
    if (!bar) return;
    const groups = WL_GROUPS.filter(g => this._qbCols.some(column => column.g === g.id));
    bar.innerHTML = `<div class="wl-grp-tabs">` +
      groups.map(g => `<button type="button" data-g="${g.id}">${g.label}</button>`).join('') + `</div>`;
    bar.classList.toggle('hidden', groups.length < 2);
    bar.querySelectorAll('button[data-g]').forEach(b => {
      b.addEventListener('click', () => this.gotoGroup(b.dataset.g));
    });
    const wrap = document.getElementById('qb-wrap');
    wrap.onscroll = () => { this.syncGroup(); this.vbSchedule(); };
    this.syncGroup();
  },

  gotoGroup(g) {
    const wrap = document.getElementById('qb-wrap');
    const th = document.querySelector(`#qb-table th[data-gstart="${g}"]`);
    if (!wrap) return;
    if (g === 'base') {
      wrap.scrollTo({ left: 0, behavior: 'auto' });
      return;
    }
    if (th) wrap.scrollTo({ left: Math.max(0, th.offsetLeft - this.frozenW - 6), behavior: 'smooth' });
  },

  syncGroup() {
    const wrap = document.getElementById('qb-wrap');
    const bar = document.getElementById('qb-groups');
    if (!wrap || !bar) return;
    const pos = wrap.scrollLeft + this.frozenW + 6;
    let cur = WL_GROUPS[0].id;
    WL_GROUPS.forEach(g => {
      const th = document.querySelector(`#qb-table th[data-gstart="${g.id}"]`);
      if (th && th.offsetLeft <= pos) cur = g.id;
    });
    bar.querySelectorAll('button[data-g]').forEach(b => b.classList.toggle('active', b.dataset.g === cur));
  },

  // ===== 右键菜单 =====
  showMenu(secid, name, x, y, focus) {
    this._menuSecid = secid;
    this._menuName = name;
    this._menuFocus = focus;
    const menu = document.getElementById('qb-menu');
    menu.classList.remove('hidden');
    const w = menu.offsetWidth || 140, h = menu.offsetHeight || 120;
    menu.style.left = Math.min(x, innerWidth - w - 6) + 'px';
    menu.style.top = Math.min(y, innerHeight - h - 6) + 'px';
    if (focus) menu.querySelector('button')?.focus({ preventScroll: true });
  },
  hideMenu(restoreFocus = false) {
    document.getElementById('qb-menu')?.classList.add('hidden');
    if (restoreFocus) this.restoreRowFocus(this._menuFocus);
    this._menuFocus = null;
  },

  // ===== 加入到指定板块 弹窗（通达信式：勾选 = 属于该板块，确定时做增删 diff） =====
  openBoardPicker(secid, name) {
    // 指数不入板块
    if (/^1\.000\d{3}$/.test(String(secid || '')) || /^0\.399\d{3}$/.test(String(secid || ''))) return;
    const dlg = document.getElementById('qb-board-dialog');
    if (!dlg) return;
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
    const boards = App.ensureBoards().filter(b => !['recent', 'positions'].includes(b.kind));
    const code = String(secid).split('.')[1] || secid;
    document.getElementById('qb-bd-stock').textContent = `${name || code}（${code}）`;
    const list = document.getElementById('qb-bd-list');
    list.innerHTML = boards.map(b => {
      const has = b.stocks.some(x => x.s === secid);
      return `<label class="qb-bd-item${has ? ' in' : ''}">` +
        `<input type="checkbox" data-bid="${b.id}"${has ? ' checked' : ''}>` +
        `<span class="qb-bd-name">${esc(b.name)}</span>` +
        `<span class="qb-bd-n">${b.stocks.length} 只</span></label>`;
    }).join('') || '<div class="qb-bd-empty">暂无板块，请先新建</div>';
    const newInput = document.getElementById('qb-bd-new-input');
    newInput.value = '';
    dlg.dataset.secid = secid;
    dlg.dataset.name = name || '';
    dlg.classList.remove('hidden');
    setTimeout(() => newInput.focus(), 30);
  },

  bindBoardPicker() {
    const dlg = document.getElementById('qb-board-dialog');
    if (!dlg || dlg._bound) return;
    dlg._bound = true;
    const close = () => dlg.classList.add('hidden');
    // 新建板块：立即创建并勾选（不切换当前板块视图）
    const newBtn = document.getElementById('qb-bd-new-btn');
    const newInput = document.getElementById('qb-bd-new-input');
    const createNew = () => {
      const nm = newInput.value.trim();
      if (!nm) { newInput.focus(); return; }
      const boards = App.ensureBoards();
      if (boards.some(b => b.name === nm)) { newInput.select(); return; }
      const id = 'b_' + Date.now().toString(36);
      boards.push({ id, name: nm, stocks: [] });
      App.saveBoards(boards);
      if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
      // 列表刷新并勾选新板块
      const list = document.getElementById('qb-bd-list');
      const empty = list.querySelector('.qb-bd-empty');
      if (empty) empty.remove();
      list.insertAdjacentHTML('beforeend',
        `<label class="qb-bd-item">` +
        `<input type="checkbox" data-bid="${id}" checked>` +
        `<span class="qb-bd-name">${nm.replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]))}</span>` +
        `<span class="qb-bd-n">0 只</span></label>`);
      newInput.value = '';
      newInput.focus();
    };
    newBtn.addEventListener('click', createNew);
    newInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); createNew(); }
      e.stopPropagation();
    });
    // 确定：按勾选状态做 diff（新勾选→加入板块；取消勾选→移出板块）
    document.getElementById('qb-bd-ok').addEventListener('click', () => {
      const secid = dlg.dataset.secid, name = dlg.dataset.name || '';
      if (secid) {
        const checked = new Set(Array.from(dlg.querySelectorAll('input[type=checkbox]:checked')).map(c => c.dataset.bid));
        const boards = App.ensureBoards();
        boards.forEach(b => {
          const has = b.stocks.some(x => x.s === secid);
          const want = checked.has(b.id);
          if (want && !has) b.stocks.unshift({ s: secid, n: name });
          else if (!want && has) b.stocks = b.stocks.filter(x => x.s !== secid);
        });
        App.saveBoards(boards);
        App.renderWatchlist();
        if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
      }
      close();
    });
    document.getElementById('qb-bd-cancel').addEventListener('click', close);
    dlg.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  },

  runMenu(act) {
    const secid = this._menuSecid, name = this._menuName || '';
    if (!secid) return;
    if (act === 'open') enterAnalysis(secid, name);
    else if (act === 'add') App.addToWatchlist(secid, name);
    else if (act === 'toboard') this.openBoardPicker(secid, name);
    else if (act === 'remove') {
      const l = App.getWatchlist().filter(x => x !== secid);
      App.saveWatchlist(l); App.renderWatchlist();
    } else if (act === 'boards') {
      // 所属板块：进入个股分析，该页下方的「所属板块涨幅榜」即展示全部关联板块
      enterAnalysis(secid, name);
      const bp = document.getElementById('bottom-panel');
      if (bp.classList.contains('collapsed')) toggleBottomPanel(true);
    }
  },

  // 分批拉取全字段行情（服务端 /api/watchlist-ex 单请求上限 50 只）
  async fetchQuotes(secids) {
    const map = {};
    const chunks = [];
    for (let i = 0; i < secids.length; i += 50) chunks.push(secids.slice(i, i + 50));
    await Promise.all(chunks.map(async ch => {
      try {
        const j = await API.watchlistEx(ch.join(','));
        if (j.code === 0 && j.map) Object.assign(map, j.map);
      } catch (e) { /* 单批失败忽略，留空列 */ }
    }));
    return map;
  }
};
