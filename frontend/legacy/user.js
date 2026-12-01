// 用户模块：服务端账户体系（注册/登录走 /api/user 接口，数据落盘服务端，跨浏览器/设备可登录同一账号）
// 密码仅以 SHA-256 散列传输；会话 token 存本浏览器 localStorage（7 天有效）
// 账户资产数据仍取自本机 Trade 模拟盘；委托记录由 Trade.buy/sell 同步写入 state.orders
const UserMod = {
  KEY_TOKEN: 'tdx_token',
  INIT_CAPITAL: 1000000,     // 模拟盘初始资金
  orderPage: 'todayOrders',  // 委托信息当前子页
  currentUser: '',           // 登录后由服务端会话校验得出

  dayStart() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); },

  // ===== 服务端账户 API =====
  async hash(str) {
    const bytes = new TextEncoder().encode(String(str));
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    }
    // 兜底：非安全上下文（如 http://192.168.x.x 局域网 IP）下 crypto.subtle 不存在，
    // 使用纯 JS 实现计算标准 SHA-256，结果与 Web Crypto 完全一致
    return this.sha256Soft(bytes);
  },

  // 纯 JS SHA-256（输入为 UTF-8 字节序列）
  sha256Soft(bytes) {
    const K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    let H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const l = bytes.length, bitLen = l * 8;
    const total = Math.ceil((l + 1 + 8) / 64) * 64;
    const m = new Uint8Array(total);
    m.set(bytes); m[l] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(total - 8, Math.floor(bitLen / 4294967296));
    dv.setUint32(total - 4, bitLen >>> 0);
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let i = 0; i < total; i += 64) {
      for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4);
      for (let t = 16; t < 64; t++) {
        const s0 = rotr(w[t-15], 7) ^ rotr(w[t-15], 18) ^ (w[t-15] >>> 3);
        const s1 = rotr(w[t-2], 17) ^ rotr(w[t-2], 19) ^ (w[t-2] >>> 10);
        w[t] = (w[t-16] + s0 + w[t-7] + s1) >>> 0;
      }
      let [a,b,c,d,e,f,g,h] = H;
      for (let t = 0; t < 64; t++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      const rnd = [a,b,c,d,e,f,g,h];
      H = H.map((v, idx) => (v + rnd[idx]) >>> 0);
    }
    return H.map(v => v.toString(16).padStart(8, '0')).join('');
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
    try { localStorage.setItem(this.KEY_TOKEN, j.token); } catch (e) {}
    this.currentUser = j.user;
    return null;
  },
  async login(u, p) {
    const h = await this.hash(p || '');
    const j = await this.call('login', { user: u, hash: h });
    if (j.code !== 0) return j.msg || '登录失败';
    try { localStorage.setItem(this.KEY_TOKEN, j.token); } catch (e) {}
    this.currentUser = j.user;
    return null;
  },
  logout() {
    const token = this.token();
    if (token) this.call('logout', { token });   // 服务端销毁会话（异步不等待）
    try { localStorage.removeItem(this.KEY_TOKEN); } catch (e) {}
    this.currentUser = '';
  },
  // 启动时用 token 自动登录：任何浏览器/设备只要登录过一次，7 天内重开无需再输密码
  async validateSession() {
    const token = this.token();
    if (!token) return;
    const j = await this.call('session', { token });
    if (j.code === 0) this.currentUser = j.user;
    else { try { localStorage.removeItem(this.KEY_TOKEN); } catch (e) {} this.currentUser = ''; }
  },
  token() { try { return localStorage.getItem(this.KEY_TOKEN) || ''; } catch (e) { return ''; } },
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
      // 无保存账号时保持 HTML 默认勾选（记住账号）
    } catch (e) {}
    $('login-eye').addEventListener('click', () => {
      const p = $('login-pwd');
      p.type = p.type === 'password' ? 'text' : 'password';
    });
    $('login-forgot').addEventListener('click', () =>
      this.toast('本机模拟环境无密码找回：请直接重新注册一个新账号'));

    // 登录
    $('login-submit').addEventListener('click', async () => {
      const err = await this.login($('login-user').value, $('login-pwd').value);
      if (err) return msg($('login-msg'), err, false);
      this.rememberUser();
      this.toast('登录成功，欢迎 ' + this.current());
      this.afterAuthChange();
      // 登录成功后自动跳转到用户主界面（账户总览）
      if (typeof setUserPage === 'function') setUserPage('account');
    });
    // 注册（注册成功即登录）
    $('register-submit').addEventListener('click', async () => {
      const err = await this.register($('login-user').value, $('login-pwd').value);
      if (err) return msg($('login-msg'), err, false);
      this.rememberUser();
      this.toast('注册成功并已登录：' + this.current());
      this.afterAuthChange();
      // 注册成功后同样自动跳转到用户主界面
      if (typeof setUserPage === 'function') setUserPage('account');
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
        this.afterAuthChange();
        if (typeof setUserPage === 'function') setUserPage('login');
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
    $('orders-table').addEventListener('click', e => {
      const redoBtn = e.target.closest('button.od-redo');
      if (redoBtn) {
        const o = (Trade.state.pending || []).find(x => x.id === redoBtn.dataset.oid);
        if (!o) { this.toast('委托已不在队列中'); return; }
        // 切到委托对应个股（弹窗以当前个股为准），再打开下单窗口并预填原价格/数量
        const go = () => {
          if (typeof window.openTradeModal === 'function') {
            window.openTradeModal(o.side, { id: o.id, price: o.price, shares: o.shares });
          } else this.toast('下单窗口未就绪，请刷新页面');
        };
        if (typeof App !== 'undefined' && App.secid !== o.secid && typeof App.selectSymbol === 'function') {
          Promise.resolve(App.selectSymbol(o.secid, o.name)).then(go);
        } else go();
        return;
      }
      const btn = e.target.closest('button.od-cancel');
      if (!btn) return;
      const r = Trade.cancelOrder(btn.dataset.oid);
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
    this.validateSession().then(() => this.afterAuthChange());
  },

  // 登录/注册/登出后统一刷新
  afterAuthChange() {
    this.syncSession();
    this.syncGates();
    this.refreshAccount();
    this.renderOrders();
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
    ['panel-account', 'panel-orders', 'panel-password'].forEach(id => {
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
    const total = cash + mv;
    // 当日盈亏：当前总资产 − 最近一个「今日之前」的日终快照（无快照则 0）
    const today = new Date().toISOString().slice(0, 10);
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
    setVal('ah-mv', fmtAmount(mv));
    setVal('ah-daypnl', fmtAmount(dayPnl) + (prev != null ? '' : '（无上日快照）'), cls(dayPnl));
    setVal('ah-totalpnl', fmtAmount(totalPnl), cls(totalPnl));
    setVal('ah-avail', fmtAmount(cash));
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
    // 金额隐藏切换（截图里的 👁）
    const assets = $('ah-assets');
    $('ah-eye').addEventListener('click', () => {
      this.hideAmounts = !this.hideAmounts;
      try { localStorage.setItem('tdx_hide_amounts', this.hideAmounts ? '1' : '0'); } catch (e) {}
      this.refreshAccount();
    });
    try { this.hideAmounts = localStorage.getItem('tdx_hide_amounts') === '1'; } catch (e) { this.hideAmounts = false; }
    // 买 / 卖：复用模拟交易下单弹窗
    $('ah-buy').addEventListener('click', () => $('btn-buy').click());
    $('ah-sell').addEventListener('click', () => $('btn-sell').click());
    // 撤：市价单即时成交无待撤单 → 跳当日委托查看
    $('ah-cancel').addEventListener('click', () => {
      this.jumpOrders('todayOrders');
      this.toast('模拟盘市价单即时成交，无待撤委托（可查看当日委托）');
    });
    // 持：持仓 → 模拟交易页
    $('ah-hold').addEventListener('click', () => { if (typeof setUserPage === 'function') setUserPage('trade'); });
    // 委托快捷行
    document.querySelectorAll('.ah-quick-item[data-jump]').forEach(b => b.addEventListener('click', () => {
      const j = b.dataset.jump;
      if (j === 'analysis') { if (typeof setUserPage === 'function') setUserPage('trade'); return; }
      this.jumpOrders(j);
    }));
    // 功能宫格 / 菜单列表
    document.querySelectorAll('.ah-grid-item[data-act], .ah-row[data-act]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.act;
      if (act === 'todo') { this.toast('该功能暂未开放，敬请期待'); return; }
      if (act === 'reset') { this.toggleResetBox(); return; }   // 初始资产重置：页内确认面板
      if (typeof setUserPage === 'function') setUserPage(act);
    }));
    // 重置面板：取消 / 确认
    $('ah-reset-cancel').addEventListener('click', () => this.toggleResetBox(false));
    $('ah-reset-ok').addEventListener('click', () => {
      const cap = Number($('ah-reset-capital').value);
      if (!isFinite(cap) || cap < 10000) { this.toast('初始资金至少 10000 元'); return; }
      if (typeof Trade === 'undefined') return;
      Trade.reset(cap);
      this.toggleResetBox(false);
      this.toast('资产已重置：初始资金 ' + fmtAmount(Math.round(cap)) + '，持仓与委托已清空');
    });
    // 切换账户 / 退出登录
    const goLogout = () => {
      if (this.isLogin()) {
        this.logout(); this.afterAuthChange();
        this.toast('已退出登录');
      }
      if (typeof setUserPage === 'function') setUserPage('login');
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
      const inp = document.getElementById('ah-reset-capital');
      inp.value = Trade.state.capital || Trade.DEFAULT_CAPITAL || 1000000;
      const n = Object.keys(Trade.state.positions || {}).length;
      const od = (Trade.state.orders || []).length + (Trade.state.trades || []).length;
      document.getElementById('ah-reset-warn').textContent =
        `重置将清空当前 ${n} 只持仓、${od} 条委托与成交记录，资金恢复到初始值，操作不可撤销。`;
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
    const timeStr = t => {
      const d = new Date(t);
      return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    const empty = n => `<tr><td colspan="${n}" style="text-align:center;color:var(--dim)">暂无记录</td></tr>`;
    let head, rows;
    if (page === 'todayOrders' || page === 'histOrders') {
      const list = (Trade.state.orders || []).filter(o => isToday(o.t) === (page === 'todayOrders'));
      // 当日委托页：排队中的置顶显示（附撤单按钮）
      const pend = page === 'todayOrders' ? (Trade.state.pending || []) : [];
      head = '<tr><th>时间</th><th>方向</th><th>代码</th><th>名称</th><th>委托价/成交价</th><th>数量(股)</th><th>金额</th><th>费用(元)</th><th>状态</th><th>操作</th></tr>';
      const pendRows = pend.map(o => `<tr>
        <td class="num">${timeStr(o.t)}</td>
        <td class="${o.side === 'B' ? 'up' : 'down'}">${o.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${o.secid.split('.')[1]}</td><td class="wl-name">${o.name}</td>
        <td class="num">${(+o.price).toFixed(2)}</td><td class="num">${o.shares}</td>
        <td class="num">${fmtAmount(o.price * o.shares)}</td>
        <td class="num">--</td>
        <td><span style="color:#eab308">排队中</span>（最新价触及委托价即成交）</td>
        <td style="white-space:nowrap"><button type="button" class="od-redo" data-oid="${o.id}" style="cursor:pointer;padding:2px 10px;margin-right:6px;background:#374151;color:#93c5fd;border:1px solid #1e40af;border-radius:4px">重新委托</button><button type="button" class="od-cancel" data-oid="${o.id}" style="cursor:pointer;padding:2px 10px;background:#374151;color:#fca5a5;border:1px solid #7f1d1d;border-radius:4px">撤单</button></td></tr>`);
      const doneRows = list.map(o => `<tr data-secid="${o.secid}" data-name="${o.name}">
        <td class="num">${timeStr(o.t)}</td>
        <td class="${o.side === 'B' ? 'up' : 'down'}">${o.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${o.secid.split('.')[1]}</td><td class="wl-name">${o.name}</td>
        <td class="num">${(+o.price).toFixed(2)}</td><td class="num">${o.shares}</td>
        <td class="num">${fmtAmount(o.price * o.shares)}</td>
        <td class="num">${o.fee != null ? o.fee.toFixed(2) : '--'}</td>
        <td>${o.status || '全部成交'}</td><td>--</td></tr>`);
      rows = pendRows.join('') + doneRows.join('');
      tb.innerHTML = `<thead>${head}</thead><tbody>${rows || empty(10)}</tbody>`;
    } else {
      const list = (Trade.state.trades || []).filter(o => isToday(o.t) === (page === 'todayTrades'));
      head = '<tr><th>时间</th><th>方向</th><th>代码</th><th>名称</th><th>成交价</th><th>数量(股)</th><th>金额</th><th>费用(元)</th></tr>';
      rows = list.map(o => `<tr data-secid="${o.secid}" data-name="${o.name}">
        <td class="num">${timeStr(o.t)}</td>
        <td class="${o.side === 'B' ? 'up' : 'down'}">${o.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${o.secid.split('.')[1]}</td><td class="wl-name">${o.name}</td>
        <td class="num">${(+o.price).toFixed(2)}</td><td class="num">${o.shares}</td>
        <td class="num">${fmtAmount(o.price * o.shares)}</td>
        <td class="num">${o.fee != null ? o.fee.toFixed(2) : '--'}</td></tr>`).join('');
      tb.innerHTML = `<thead>${head}</thead><tbody>${rows || empty(8)}</tbody>`;
    }
  }
};
