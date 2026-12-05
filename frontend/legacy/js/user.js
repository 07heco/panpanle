// 用户模块：服务端账户体系（注册/登录走 /api/user 接口，数据落盘服务端，跨浏览器/设备可登录同一账号）
// 密码以 SHA-256 散列传输。会话按浏览器的保持在线设置保存。
// 账户资产数据仍取自本机 Trade 模拟盘；委托记录由 Trade.buy/sell 同步写入 state.orders
const UserMod = {
  keepAliveTimer: null,
  INIT_CAPITAL: 1000000,     // 模拟盘初始资金
  orderPage: 'todayOrders',  // 委托信息当前子页
  currentUser: '',           // 登录后由服务端会话校验得出

  dayStart() { return Date.parse(Trade.todayStr() + 'T00:00:00+08:00'); },

  // ===== 服务端账户 API =====
  async hash(str) {
    const { hashPassword } = await import('/js/password-hash.mjs');
    return hashPassword(str);
  },

  async call(path, body) {
    try {
      const r = await fetch('/api/user/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
      return await r.json();
    } catch (e) { return { code: 1, msg: '服务未响应：' + e.message }; }
  },

  current() { return this.currentUser; },
  isLogin() { return !!this.currentUser; },

  async register(u, p) {
    const h = await this.hash(p || '');
    if (p && p.length < 6) return '密码至少 6 位';
    const j = await this.call('register', { user: u, hash: h });
    if (j.code !== 0) return j.msg || '注册失败';
    PanpanleSession.store(j.token, this.loginRetention());
    this.scheduleExpiry();
    this.currentUser = j.user;
    return null;
  },
  async login(u, p) {
    const h = await this.hash(p || '');
    const j = await this.call('login', { user: u, hash: h });
    if (j.code !== 0) return j.msg || '登录失败';
    PanpanleSession.store(j.token, this.loginRetention());
    this.scheduleExpiry();
    this.currentUser = j.user;
    return null;
  },
  logout() {
    const token = this.token();
    if (token) this.call('logout', { token });   // 服务端销毁会话（异步不等待）
    PanpanleSession.clear(token);
    clearTimeout(this.keepAliveTimer);
    this.currentUser = '';
  },
  // 启动时用 token 自动登录：任何浏览器/设备只要登录过一次，7 天内重开无需再输密码
  async validateSession() {
    const token = this.token();
    if (!token) return false;
    const j = await this.call('session', { token });
    if (token !== this.token() || j.msg?.startsWith('服务未响应')) return false;
    if (j.code === 0) this.currentUser = j.user;
    else { PanpanleSession.clear(token); this.currentUser = ''; }
    this.scheduleExpiry();
    return this.isLogin();
  },
  token() { return PanpanleSession.token(); },
  scheduleExpiry() {
    clearTimeout(this.keepAliveTimer);
    const token = localStorage.getItem(PanpanleSession.key);
    const deadline = Number(localStorage.getItem(PanpanleSession.expiry));
    if (!token || !deadline || sessionStorage.getItem(PanpanleSession.key)) return;
    this.keepAliveTimer = setTimeout(() => {
      if (token !== localStorage.getItem(PanpanleSession.key) ||
          deadline !== Number(localStorage.getItem(PanpanleSession.expiry))) return;
      PanpanleSession.clear(token);
      void this.call('logout', { token });
      this.currentUser = '';
      this.afterAuthChange();
      if (typeof requireLogin === 'function') requireLogin();
      this.toast('登录已过期（保持在线时间到），请重新登录');
    }, Math.max(0, deadline - Date.now()));
  },
  renderKeepAlive() {
    const mode = PanpanleSession.mode();
    const label = { '24h': '24 小时', '3h': '3 小时', off: '不保持在线' }[mode] || '24 小时';
    document.getElementById('ah-ka-val').textContent = label;
    document.querySelectorAll('#ka-modal .ka-opt').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.v === mode));
    });
  },
  loginRetention() {
    return document.querySelector('input[name="login-retention"]:checked')?.value || PanpanleSession.mode();
  },
  async changePwd(oldP, newP) {
    if (!this.isLogin()) return '未登录';
    if (!newP || newP.length < 6) return '新密码至少 6 位';
    const j = await this.call('password', {
      token: this.token(),
      oldHash: await this.hash(oldP || ''),
      newHash: await this.hash(newP)
    });
    if (j.code !== 0) return j.msg || '修改失败';
    return null;
  },
  async removeAccount(password) {
    if (!this.isLogin()) return '未登录';
    const result = await this.call('remove', { token: this.token(), hash: await this.hash(password || '') });
    return result.code === 0 ? null : (result.msg || '注销失败');
  },

  // ===== UI =====
  init() {
    if (window.__userModInited) return;
    window.__userModInited = true;
    const $ = id => document.getElementById(id);
    const msg = (el, text, ok) => { el.textContent = text; el.className = 'pwd-msg ' + (ok ? 'ok' : 'err'); };

    // 登录页：记住账号 / 密码可见切换 / 忘记密码
    try {
      const saved = localStorage.getItem('tdx_remember_user');
      if (saved) { $('login-user').value = saved; $('login-remember').checked = true; }
      const mode = PanpanleSession.mode();
      const option = document.querySelector(`input[name="login-retention"][value="${mode}"]`);
      if (option) option.checked = true;
      // 无保存账号时保持 HTML 默认勾选（记住账号）
    } catch (e) {}
    $('login-eye').addEventListener('click', () => {
      const p = $('login-pwd');
      const visible = p.type === 'password';
      p.type = visible ? 'text' : 'password';
      const label = visible ? '隐藏密码' : '显示密码';
      const eye = $('login-eye');
      eye.setAttribute('aria-label', label);
      eye.setAttribute('aria-pressed', String(visible));
      eye.title = label;
      eye.querySelector('use').setAttribute('href', '/icons/account.svg#' + (visible ? 'eye-off' : 'eye'));
    });
    $('login-forgot').addEventListener('click', () =>
      this.toast('当前版本不支持找回密码；重新注册会创建新账号，原账号数据不会迁移'));

    // 登录
    $('login-submit').addEventListener('click', async () => {
      const err = await this.login($('login-user').value, $('login-pwd').value);
      if (err) return msg($('login-msg'), err, false);
      this.rememberUser();
      this.toast('登录成功，欢迎 ' + this.current());
      finishSignIn(this.afterAuthChange());
    });
    // 注册（注册成功即登录）
    $('register-submit').addEventListener('click', async () => {
      const err = await this.register($('login-user').value, $('login-pwd').value);
      if (err) return msg($('login-msg'), err, false);
      this.rememberUser();
      this.toast('注册成功并已登录：' + this.current());
      finishSignIn(this.afterAuthChange());
    });
    ['login-user', 'login-pwd'].forEach(id => $(id).addEventListener('keydown', e => {
      if (e.key === 'Enter') $('login-submit').click();
    }));

    // 密码修改
    $('pwd-submit').addEventListener('click', async () => {
      const n = $('pwd-new').value, n2 = $('pwd-new2').value;
      if (n !== n2) return msg($('pwd-msg'), '两次输入的新密码不一致', false);
      const err = await this.changePwd($('pwd-old').value, n);
      if (err) return msg($('pwd-msg'), err, false);
      msg($('pwd-msg'), '密码修改成功', true);
      $('pwd-old').value = $('pwd-new').value = $('pwd-new2').value = '';
    });

    // 退出登录（顶栏右侧登录态区）
    $('user-session').addEventListener('click', e => {
      if (e.target.dataset && e.target.dataset.act === 'logout' && this.isLogin()) {
        this.logout();
        location.replace('/account/?panel=login');
      }
    });

    // 委托信息子页切换
    $('order-subtabs').addEventListener('click', e => {
      const b = e.target.closest('button[data-opage]');
      if (!b || b.classList.contains('active')) return;
      this.orderPage = b.dataset.opage;
      document.querySelectorAll('#order-subtabs button').forEach(x => x.classList.toggle('active', x === b));
      this.renderOrders();
    });

    // 排队中委托：撤单 / 重新委托按钮（事件委托，绑定一次）
    $('orders-table').addEventListener('click', async e => {
      const redoBtn = e.target.closest('button.od-redo');
      if (redoBtn) {
        const o = (Trade.state.pending || []).find(x => x.id === redoBtn.dataset.oid);
        if (!o) { this.toast('委托已不在队列中'); return; }
        window.openTradeModal?.(o.side, o);
        return;
      }
      const btn = e.target.closest('button.od-cancel');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      const r = await Trade.submitOrder(state => Trade.cancelInState(state, btn.dataset.oid));
      btn.disabled = false;
      if (r.err) this.toast(r.err);
      else this.toast('撤单成功，冻结资金 / 持仓已解冻');
    });

    // 账户总览首页交互
    this.initHome();

    // 门禁遮罩上的「前往登录」按钮
    document.querySelectorAll('.gate-go-login').forEach(btn => btn.addEventListener('click', () => {
      if (typeof setUserPage === 'function') setUserPage('login');
    }));

    this.syncSession();
    this.syncGates();
    // 启动时用服务端会话 token 自动登录（跨浏览器/设备共享账号）
    this.scheduleExpiry();
    this.renderKeepAlive();
    const keepAlive = $('ka-modal');
    $('panel-account').querySelector('[data-act="keepalive"]').addEventListener('click', () => keepAlive.showModal());
    keepAlive.querySelectorAll('.ka-opt').forEach(button => {
      button.addEventListener('click', () => {
        const token = this.token();
        localStorage.setItem(PanpanleSession.preference, button.dataset.v);
        if (token) PanpanleSession.store(token, button.dataset.v);
        this.scheduleExpiry();
        this.renderKeepAlive();
        keepAlive.close();
      });
    });
    window.addEventListener('storage', event => {
      this.renderKeepAlive();
      this.scheduleExpiry();
      if (event.key !== PanpanleSession.key && event.key !== null) return;
      this.currentUser = '';
      this.syncSession();
      this.syncGates();
      this.validateSession().then(valid => {
        this.afterAuthChange();
        if (!valid && typeof requireLogin === 'function') requireLogin();
      });
    });
    return this.validateSession()
      .then(() => this.afterAuthChange())
      .then(() => this.isLogin());
  },

  // 登录/注册/登出后统一刷新
  afterAuthChange() {
    AssetAnalysis.close();
    this.syncSession();
    this.syncGates();
    if (typeof App !== 'undefined') {
      const token = this.isLogin() ? this.token() : '';
      App.syncWatchlist(token);
      void App.syncRecent(token);
    }
    const ready = Trade.cloudLoad().then(() => {
      this.refreshAccount(); this.renderOrders();
      if (typeof WlBoards !== 'undefined') WlBoards.renderChips();
    });
    if (App.view === 'user' && document.body.dataset.userPage === 'trade' && !this.token()) setUserPage('trade');
    this.refreshAccount();
    this.renderOrders();
    document.dispatchEvent(new Event('panpanle:account-changed'));
    return ready;
  },

  // 顶栏右侧登录态
  syncSession() {
    const el = document.getElementById('user-session');
    if (!el) return;
    const u = this.current();
    el.innerHTML = u
      ? `当前用户：<b>${u}</b> <button type="button" class="logout-btn" data-act="logout">退出</button>`
      : '未登录（在「用户登录」页注册 / 登录）';
  },

  // 未登录时，账户/委托/密码页显示遮罩提示
  syncGates() {
    const login = this.isLogin();
    const trade = document.getElementById('panel-trade');
    const session = Trade.sync.session;
    const ready = login && session?.ready && Trade.sync.isCurrent(session);
    const body = trade.querySelector('.trade-grid');
    trade.querySelector('.trade-head').classList.toggle('hidden', !ready);
    body.classList.toggle('hidden', !ready);
    trade.querySelector('#trade-loading').classList.toggle('hidden', ready);
    document.getElementById('ah-history-open').classList.toggle('hidden', !login);
    ['panel-account', 'panel-orders', 'panel-password', 'panel-profile', 'panel-record'].forEach(id => {
      const gate = document.querySelector('#' + id + ' .login-gate');
      if (gate) gate.classList.toggle('hidden', login);
    });
  },

  // 账户总览首页 + 账户信息：资产 / 可用资金 / 参考市值 / 当日盈亏 / 盈亏 / 可取
  refreshAccount() {
    const $ = id => document.getElementById(id);
    if (typeof Trade === 'undefined' || !Trade.state || !$('ah-total')) return;
    this.syncGates();
    const st = Trade.state;
    const cash = st.cash, mv = Trade.totalMarketValue();
    const total = Trade.totalAssets();
    // 当日盈亏：当前总资产 − 最近一个「今日之前」的日终快照（无快照则 0）
    const today = Trade.todayStr();
    let prev = null;
    for (let i = st.equity.length - 1; i >= 0; i--) {
      if (st.equity[i].d !== today) { prev = st.equity[i].v; break; }
    }
    const dayPnl = prev == null ? 0 : total - prev;
    const totalPnl = total - (st.capital || this.INIT_CAPITAL);
    const setVal = (id, v, clsName) => {
      const el = $(id);
      if (!el) return;
      el.textContent = this.hideAmounts ? '****' : v;
      if (clsName != null) el.className = 'ah-val ' + clsName;
    };
    setVal('ah-total', fmtAmount(total));
    setVal('ah-cash', fmtAmount(cash));
    const frozen = Trade.frozenCash();
    const frozenLabel = this.hideAmounts ? '****' : fmtAmount(frozen);
    $('ah-frozen').textContent = frozen ? '含委托冻结 ' + frozenLabel : '';
    $('ah-cash-note').textContent = frozen ? '委托冻结 ' + frozenLabel : '';
    $('ah-daypnl-note').textContent = prev == null ? '无上日快照' : frozen ? '未成交买单不计盈亏' : '';
    setVal('ah-mv', fmtAmount(mv));
    setVal('ah-daypnl', fmtAmount(dayPnl), cls(dayPnl));
    setVal('ah-totalpnl', fmtAmount(totalPnl), cls(totalPnl));
    setVal('ah-avail', fmtAmount(cash));
    const eye = $('ah-eye');
    if (eye) {
      eye.setAttribute('aria-label', this.hideAmounts ? '显示资产金额' : '隐藏资产金额');
      eye.toggleAttribute('data-hidden', Boolean(this.hideAmounts));
    }
    // 资金账户名：登录后显示用户名
    const acc = $('ah-account');
    if (acc) acc.textContent = this.isLogin() ? this.current() : '未登录';
  },

  // 记住账号：勾选时把用户名存 localStorage，下次自动填入
  rememberUser() {
    try {
      if (document.getElementById('login-remember').checked) {
        localStorage.setItem('tdx_remember_user', document.getElementById('login-user').value.trim());
      } else {
        localStorage.removeItem('tdx_remember_user');
      }
    } catch (e) {}
  },

  // ===== 账户总览首页交互 =====
  initHome() {
    if (this.__homeInited) return;
    this.__homeInited = true;
    const $ = id => document.getElementById(id);
    $('ah-eye').addEventListener('click', () => {
      this.hideAmounts = !this.hideAmounts;
      try { localStorage.setItem('tdx_hide_amounts', this.hideAmounts ? '1' : '0'); } catch (e) {}
      this.refreshAccount();
    });
    try { this.hideAmounts = localStorage.getItem('tdx_hide_amounts') === '1'; } catch (e) { this.hideAmounts = false; }
    // 买 / 卖：复用模拟交易下单弹窗
    $('ah-buy').addEventListener('click', () => $('btn-buy').click());
    $('ah-sell').addEventListener('click', () => $('btn-sell').click());
    // 撤单入口：跳转到包含待成交委托的列表。
    $('ah-cancel').addEventListener('click', () => {
      this.jumpOrders('todayOrders');
    });
    // 持：持仓 → 模拟交易页
    $('ah-hold').addEventListener('click', () => { if (typeof setUserPage === 'function') setUserPage('trade'); });
    // 委托快捷行
    document.querySelectorAll('.acct-home [data-jump]').forEach(b => b.addEventListener('click', () => {
      this.jumpOrders(b.dataset.jump);
    }));
    // 功能宫格 / 菜单列表
    document.querySelectorAll('.acct-home [data-act]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.act;
      if (act === 'todo') { this.toast('该功能暂未开放，敬请期待'); return; }
      if (act === 'keepalive') return;
      if (act === 'analysis') { void AssetAnalysis.open(); return; }
      if (act === 'reset') { this.toggleResetBox(); return; }   // 初始资产重置：页内确认面板
      if (typeof setUserPage === 'function') setUserPage(act);
    }));
    // 重置面板：取消 / 确认
    $('ah-reset-cancel').addEventListener('click', () => this.toggleResetBox(false));
    $('ah-reset-ok').addEventListener('click', async () => {
      const cap = Number($('ah-reset-capital').value);
      if (!isFinite(cap) || cap < 10000) { this.toast('初始资金至少 10000 元'); return; }
      if (typeof Trade === 'undefined') return;
      const button = $('ah-reset-ok');
      button.disabled = true;
      try {
        if (!await Trade.reset(cap, this.resetRevision)) {
          if (!$('ah-reset-box').classList.contains('hidden')) this.toggleResetBox(true);
          return;
        }
        this.toggleResetBox(false);
        this.toast('资产已重置：初始资金 ' + fmtAmount(Math.round(cap)) + '，持仓与委托已清空');
      } finally {
        button.disabled = false;
      }
    });
    $('ah-history-open').addEventListener('click', () => this.openTradeHistory());
    $('ah-history-close').addEventListener('click', () => this.closeTradeHistory());
    $('ah-history-restore').addEventListener('click', async event => {
      const button = event.currentTarget;
      const view = this.tradeHistory;
      if (!view || button.disabled) return;
      button.disabled = true;
      const targetRevision = Number($('ah-history-version').value);
      const restored = await Trade.sync.replace('restore', { targetRevision }, view.revision);
      if (view !== this.tradeHistory || !Trade.sync.isCurrent(view.session)) return;
      if (restored) {
        this.closeTradeHistory();
        this.toast('模拟盘存档已恢复');
      } else {
        await this.openTradeHistory();
      }
    });
    // 切换账户 / 退出登录
    const goLogout = () => {
      if (this.isLogin()) this.logout();
      location.replace('/account/?panel=login');
    };
    $('ah-switch').addEventListener('click', goLogout);
    $('ah-logout').addEventListener('click', goLogout);
  },

  // 初始资产重置面板：展开 / 收起（force 为 true/false 时强制；缺省则取反）
  toggleResetBox(force) {
    const box = document.getElementById('ah-reset-box');
    if (!box || typeof Trade === 'undefined') return;
    const show = force === true ? true : force === false ? false : box.classList.contains('hidden');
    box.classList.toggle('hidden', !show);
    if (show) {
      this.closeTradeHistory();
      this.resetRevision = Trade.sync.session?.revision;
      const inp = document.getElementById('ah-reset-capital');
      inp.value = Trade.state.capital || Trade.DEFAULT_CAPITAL || 1000000;
      const n = Object.keys(Trade.state.positions || {}).length;
      const od = Trade.state.pending.length + Trade.state.orders.length;
      const note = this.isLogin() ? '可在存档历史中恢复本次重置前的已保存版本。' : '游客盘重置后无法恢复。';
      document.getElementById('ah-reset-warn').textContent =
        `重置将清空当前 ${n} 只持仓、${od} 条委托和 ${Trade.state.trades.length} 条成交记录。${note}`;
    }
  },

  closeTradeHistory() {
    this.tradeHistory = null;
    document.getElementById('ah-history-box').classList.add('hidden');
  },

  async openTradeHistory() {
    const session = Trade.sync.session;
    if (!session?.ready || !Trade.sync.isCurrent(session)) {
      this.toast('模拟盘存档正在同步，请稍后重试');
      return;
    }
    this.toggleResetBox(false);
    const view = this.tradeHistory = { session };
    const $ = id => document.getElementById(id);
    const status = $('ah-history-status');
    const versions = $('ah-history-versions');
    const select = $('ah-history-version');
    const button = $('ah-history-restore');
    $('ah-history-box').classList.remove('hidden');
    status.textContent = '正在读取存档历史…';
    versions.classList.add('hidden');
    button.disabled = true;
    select.replaceChildren();
    try {
      const result = await Trade.sync.post('history', { token: session.token });
      if (view !== this.tradeHistory || !Trade.sync.isCurrent(session)) return;
      if (result.code !== 0) throw new Error(result.msg);
      view.revision = result.revision;
      const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
      for (const version of result.versions) {
        const label = version.action === 'reset' ? '重置' : version.action === 'restore' ? '恢复' : '保存';
        select.add(new Option(`版本 ${version.revision} · ${time.format(version.at)} · ${label}`, version.revision));
      }
      const hasVersions = !!result.versions.length;
      status.textContent = hasVersions ? '恢复将替换当前模拟盘，恢复前的存档也会保留。' : '暂无历史存档';
      versions.classList.toggle('hidden', !hasVersions);
      button.disabled = !hasVersions;
    } catch (error) {
      if (view === this.tradeHistory && Trade.sync.isCurrent(session)) status.textContent = error.message || '存档历史读取失败';
    }
  },

  // 跳到委托信息页的指定子页
  jumpOrders(opage) {
    if (typeof setUserPage !== 'function') return;
    setUserPage('orders');
    this.orderPage = opage;
    const st = document.querySelector('#order-subtabs button[data-opage="' + opage + '"]');
    if (st) { document.querySelectorAll('#order-subtabs button').forEach(x => x.classList.toggle('active', x === st)); }
    this.renderOrders();
  },

  // 页内轻提示
  toast(text) {
    let t = document.getElementById('um-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'um-toast';
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  },

  // 委托信息：当日委托 / 当日成交 / 历史委托 / 历史成交
  renderOrders() {
    const tb = document.getElementById('orders-table');
    if (!tb || typeof Trade === 'undefined') return;
    this.syncGates();
    const ds = this.dayStart();
    const page = this.orderPage;
    const isToday = t => t >= ds;
    const time = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    const timeStr = t => Number.isFinite(t) ? time.format(t) : '—';
    const empty = n => `<tr><td colspan="${n}" style="text-align:center;color:var(--dim)">暂无记录</td></tr>`;
    const trades = Array.isArray(Trade.state.trades) ? Trade.state.trades : [];
    const positions = Trade.state.positions || {};
    const isCodeName = value => /^(?:\d{6}|\d{1,2}\.\d{6})$/.test(String(value || '').trim());
    const sameTrade = (left, right) => left && right && left.secid === right.secid && left.side === right.side
      && Number(left.shares) === Number(right.shares) && Number(left.price) === Number(right.price);
    const matchingTrade = entry => {
      if (entry.orderId != null) {
        const byId = trades.find(trade => trade.orderId != null && trade.orderId === entry.orderId);
        if (byId) return byId;
      }
      const byTime = trades.find(trade => sameTrade(trade, entry) && Number(trade.t) === Number(entry.t));
      return byTime || trades.find(trade => sameTrade(trade, entry));
    };
    const displayName = entry => {
      const own = String(entry.name || '').trim();
      if (own && !isCodeName(own)) return own;
      const positionName = positions[entry.secid]?.name;
      if (positionName && !isCodeName(positionName)) return positionName;
      const tradeName = matchingTrade(entry)?.name;
      if (tradeName && !isCodeName(tradeName)) return tradeName;
      return own || entry.secid?.split('.')[1] || '—';
    };
    const numericFee = value => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
    const displayFee = entry => {
      const storedFee = numericFee(entry.fee);
      if (storedFee != null) return storedFee;
      if (entry.status === '未成交' || entry.status === '已撤单') return 0;
      const tradeFee = numericFee(matchingTrade(entry)?.fee);
      if (tradeFee != null) return tradeFee;
      // 旧存档的已成交委托可能没有费用字段；按成交金额和当前费率补齐展示值。
      if ((entry.status || '全部成交') === '全部成交' && typeof Trade.calcFees === 'function') {
        const amount = Number(entry.price) * Number(entry.shares);
        if (Number.isFinite(amount) && amount >= 0 && ['B', 'S'].includes(entry.side)) {
          return Number(Trade.calcFees(amount, entry.side).total);
        }
      }
      return null;
    };
    const feeText = entry => {
      const fee = displayFee(entry);
      return fee == null ? '--' : fee.toFixed(2);
    };
    let head, rows;
    if (page === 'todayOrders' || page === 'histOrders') {
      const list = (Trade.state.orders || []).filter(o => isToday(o.t) === (page === 'todayOrders'));
      // 当日委托页：排队中的置顶显示（附撤单按钮）
      const pend = page === 'todayOrders' ? (Trade.state.pending || []).filter(o => isToday(o.t)) : [];
      head = '<tr><th>时间</th><th>方向</th><th>代码</th><th>名称</th><th>委托价/成交价</th><th>数量(股)</th><th>金额</th><th>费用(元)</th><th>状态</th><th>操作</th></tr>';
      const pendRows = pend.map(o => `<tr>
        <td class="num">${timeStr(o.t)}</td>
        <td class="${o.side === 'B' ? 'up' : 'down'}">${o.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${o.secid.split('.')[1]}</td><td class="wl-name">${displayName(o)}</td>
        <td class="num">${(+o.price).toFixed(2)}</td><td class="num">${o.shares}</td>
        <td class="num">${fmtAmount(o.price * o.shares)}</td>
        <td class="num">--</td>
        <td><span style="color:#eab308">排队中</span>（${o.side === 'B' ? `冻结资金 ${fmtAmount(Number(o.frozen) || 0)}` : `冻结 ${o.shares} 股`}）</td>
        <td style="white-space:nowrap"><button type="button" class="od-redo" data-oid="${o.id}" style="cursor:pointer;padding:2px 10px;margin-right:6px;background:#374151;color:#93c5fd;border:1px solid #1e40af;border-radius:4px">重新委托</button><button type="button" class="od-cancel" data-oid="${o.id}" style="cursor:pointer;padding:2px 10px;background:#374151;color:#fca5a5;border:1px solid #7f1d1d;border-radius:4px">撤单</button></td></tr>`);
      const doneRows = list.map(o => `<tr data-secid="${o.secid}" data-name="${displayName(o)}">
        <td class="num">${timeStr(o.t)}</td>
        <td class="${o.side === 'B' ? 'up' : 'down'}">${o.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${o.secid.split('.')[1]}</td><td class="wl-name">${displayName(o)}</td>
        <td class="num">${(+o.price).toFixed(2)}</td><td class="num">${o.shares}</td>
        <td class="num">${fmtAmount(o.price * o.shares)}</td>
        <td class="num">${feeText(o)}</td>
        <td>${o.status || '全部成交'}</td><td>--</td></tr>`);
      rows = pendRows.join('') + doneRows.join('');
      tb.innerHTML = `<thead>${head}</thead><tbody>${rows || empty(10)}</tbody>`;
    } else {
      const list = (Trade.state.trades || []).filter(o => isToday(o.t) === (page === 'todayTrades'));
      head = '<tr><th>时间</th><th>方向</th><th>代码</th><th>名称</th><th>成交价</th><th>数量(股)</th><th>金额</th><th>费用(元)</th></tr>';
      rows = list.map(o => `<tr data-secid="${o.secid}" data-name="${displayName(o)}">
        <td class="num">${timeStr(o.t)}</td>
        <td class="${o.side === 'B' ? 'up' : 'down'}">${o.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${o.secid.split('.')[1]}</td><td class="wl-name">${displayName(o)}</td>
        <td class="num">${(+o.price).toFixed(2)}</td><td class="num">${o.shares}</td>
        <td class="num">${fmtAmount(o.price * o.shares)}</td>
        <td class="num">${feeText(o)}</td></tr>`).join('');
      tb.innerHTML = `<thead>${head}</thead><tbody>${rows || empty(8)}</tbody>`;
    }
  }
};
