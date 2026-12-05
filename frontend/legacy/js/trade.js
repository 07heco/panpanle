// 模拟交易模块：本地模拟盘（数据存 localStorage，不接真实交易）
// 交易规则与实盘 A 股一致：涨跌停限制、T+1、佣金/印花税/过户费
// 委托撮合：下单后进入委托队列排队等待（买入冻结资金 / 卖出冻结持仓），
// 交易时段内随行情刷新撮合——最新价触及委托价即成交（限价保护：以不劣于委托价的更优价成交），可撤单
const Trade = {
  KEY: 'tdx_trade_v1',
  DEFAULT_CAPITAL: 1000000,  // 默认初始资金 100 万
  // 实盘费率：佣金万 2.5（最低 5 元，双边）、印花税卖出 0.05%、过户费 0.001%（双边）
  FEE: { commission: 0.00025, minCommission: 5, stamp: 0.0005, transfer: 0.00001 },
  state: { cash: 1000000, positions: {}, trades: [], equity: [] },

  freshState(value) {
    return { cash: this.DEFAULT_CAPITAL, capital: this.DEFAULT_CAPITAL, positions: {},
      trades: [], orders: [], pending: [], equity: [], ...value, intraday: value?.intraday ?? [] };
  },

  load() {
    let guest = null;
    try {
      if (!PanpanleSession.token()) guest = JSON.parse(localStorage.getItem(this.KEY));
    } catch {}
    this.state = this.freshState(guest);
    if (this.newDay()) this.save();
  },

  canEdit() {
    const session = this.sync.session;
    if (session) return session.ready && !session.replacing && this.sync.isCurrent(session);
    return typeof UserMod === 'undefined' || !UserMod.token();
  },

  save() {
    if (this.sync.session) {
      this.sync.save(this.state);
      return;
    }
    if (typeof UserMod !== 'undefined' && UserMod.token()) return;
    try { localStorage.setItem(this.KEY, JSON.stringify(this.state)); } catch {}
  },

  sync: new AccountSync('trade', 'state', value => {
    Trade.state = Trade.freshState(value);
    if (Trade.newDay()) Trade.save();
    Trade.render();
    UserMod.refreshAccount();
    UserMod.renderOrders();
  }),

  cloudLoad() {
    const token = UserMod.isLogin() ? UserMod.token() : '';
    const changed = this.sync.change(token, UserMod.current());
    if (changed || (!token && UserMod.token())) {
      UserMod.closeTradeHistory();
      UserMod.toggleResetBox(false);
      this.load();
      this.render();
    }
    return this.sync.refresh();
  },

  marketClock(time = Date.now()) {
    return new Date(time + 8 * 3600000);
  },

  todayStr() {
    return this.marketClock().toISOString().slice(0, 10);
  },

  // 跨日处理：昨日的当日买入份额恢复可卖（T+1）
  newDay(state = this.state) {
    const today = this.todayStr();
    let changed = false;
    for (const p of Object.values(state.positions || {})) {
      if (p.t1Date && p.t1Date !== today) { p.todayBuy = 0; p.t1Date = null; changed = true; }
    }
    const pending = Array.isArray(state.pending) ? state.pending : [];
    const expired = pending.filter(order => Number.isFinite(Number(order.t))
      && this.marketClock(Number(order.t)).toISOString().slice(0, 10) < today);
    if (!expired.length) return changed;
    state.pending = pending.filter(order => !expired.includes(order));
    if (!Array.isArray(state.orders)) state.orders = [];
    for (const order of expired.slice().reverse()) {
      if (order.side === 'B') {
        const frozen = Number.isFinite(Number(order.frozen))
          ? Number(order.frozen)
          : Number(order.price) * Number(order.shares) + this.calcFees(Number(order.price) * Number(order.shares), 'B').total;
        state.cash += frozen;
      } else {
        const position = state.positions?.[order.secid];
        if (position) position.frozen = Math.max((position.frozen || 0) - order.shares, 0);
      }
      state.orders.unshift({ t: order.t, orderId: order.id, side: order.side, secid: order.secid,
        name: order.name, price: order.price, shares: order.shares, fee: 0, status: '未成交' });
    }
    return true;
  },

  // ===== 实盘规则工具 =====
  // A 股连续竞价时段：周一至周五 9:30-11:30 / 13:00-15:00
  isTradeTime() {
    const d = this.marketClock();
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) return false;
    const m = d.getUTCHours() * 60 + d.getUTCMinutes();
    return (m >= 570 && m < 690) || (m >= 780 && m < 900);
  },
  sessionNote() { return this.isTradeTime() ? '交易时段' : '非交易时段（周末或 9:30-11:30/13:00-15:00 之外）'; },

  // 涨跌停价（按昨收）：ST ±5%、创业板30/科创板68 ±20%、北交所 ±30%、其余主板 ±10%
  limitRange(secid, name, preClose) {
    preClose = Number(preClose);
    if (!Number.isFinite(preClose) || preClose <= 0) return null;
    const code = String(secid || '').split('.')[1] || '';
    let pct = 0.10;
    if (/ST/i.test(name || '')) pct = 0.05;
    else if (/^30/.test(code) || /^68/.test(code)) pct = 0.20;
    else if (/^(4|8|92)/.test(code)) pct = 0.30;
    const r2 = v => Math.round(v * 100) / 100;
    return { up: r2(preClose * (1 + pct)), down: r2(preClose * (1 - pct)), pct };
  },

  // 手续费：双边佣金（最低 5 元）+ 过户费；卖出另收印花税
  calcFees(amount, side) {
    const commission = Math.max(amount * this.FEE.commission, this.FEE.minCommission);
    const transfer = amount * this.FEE.transfer;
    const stamp = side === 'S' ? amount * this.FEE.stamp : 0;
    return { commission, transfer, stamp, total: commission + transfer + stamp };
  },

  // 可卖数量：持仓 − 当日买入（T+1）− 卖出委托冻结
  sellable(secid, state = this.state) {
    const p = state.positions[secid];
    if (!p) return 0;
    const locked = p.t1Date === this.todayStr() ? (p.todayBuy || 0) : 0;
    return Math.max(p.shares - locked - (p.frozen || 0), 0);
  },

  // ===== 委托排队撮合 =====
  // 撮合条件：交易时段内，最新价触及委托价即成交（买单 tick ≤ 委托价 / 卖单 tick ≥ 委托价）
  // 成交价按限价保护取更优者：买单 min(委托价, 最新价)、卖单 max(委托价, 最新价)
  matchAll(ticks) {
    if (!this.canEdit() || !this.state.pending.length || !this.isTradeTime()) return false;
    this.newDay();
    let filled = false;
    for (const o of [...this.state.pending]) {
      if (App.isIndexSecid(o.secid)) continue;
      const tick = ticks[o.secid];
      if (!tick || !isFinite(tick) || tick <= 0) continue;
      if ((o.side === 'B' && tick <= o.price) || (o.side === 'S' && tick >= o.price)) {
        this.fillOrder(o, tick);
        filled = true;
      }
    }
    if (filled) {
      this.save(); this.render();
      if (typeof UserMod !== 'undefined') UserMod.refreshAccount();
    }
    return filled;
  },

  // 单笔委托成交：解冻 → 按成交价计费过账 → 写入成交/委托记录
  fillOrder(o, tick) {
    this.state.pending = this.state.pending.filter(x => x.id !== o.id);
    const deal = o.side === 'B' ? Math.min(o.price, tick) : Math.max(o.price, tick);
    const fees = this.calcFees(deal * o.shares, o.side);
    if (o.side === 'B') {
      this.state.cash += o.frozen - (deal * o.shares + fees.total);  // 解冻后按实际成交价扣款
      const p = this.state.positions[o.secid] || { name: o.name, shares: 0, cost: 0 };
      p.shares += o.shares;
      p.cost = (p.cost * (p.shares - o.shares) + deal * o.shares) / p.shares; // 加权成本
      p.price = deal;
      p.mktValue = p.shares * deal;
      p.todayBuy = (p.todayBuy || 0) + o.shares;   // T+1：当日买入锁定
      p.t1Date = this.todayStr();
      this.state.positions[o.secid] = p;
    } else {
      const p = this.state.positions[o.secid];
      if (p) {
        p.shares -= o.shares;
        p.frozen = Math.max((p.frozen || 0) - o.shares, 0);
        p.price = deal;
        p.mktValue = p.shares * deal;
        if (p.shares === 0) delete this.state.positions[o.secid];
      }
      this.state.cash += deal * o.shares - fees.total;
    }
    const rec = { t: Date.now(), orderId: o.id, side: o.side, secid: o.secid, name: o.name,
      price: deal, shares: o.shares, fee: +fees.total.toFixed(2) };
    this.state.trades.unshift(rec);
    this.state.orders.unshift({ ...rec, status: '全部成交' });
    this.snapshot();
    if (typeof UserMod !== 'undefined') {
      UserMod.toast(`委托成交：${o.side === 'B' ? '买入' : '卖出'} ${o.name} ${o.shares} 股 @ ${deal.toFixed(2)} 元`);
      UserMod.renderOrders();
    }
  },

  // 撤单：解冻资金 / 持仓，写入委托记录（状态「已撤单」）
  cancelOrder(id) {
    if (!this.canEdit()) return { err: '模拟盘存档正在同步，请稍后重试' };
    const result = this.cancelInState(this.state, id);
    if (!result.err) this.commitLocalOrder();
    return result;
  },

  cancelInState(state, id) {
    const o = (state.pending || []).find(x => x.id === id);
    if (!o) return { err: '委托不存在或已成交' };
    state.pending = state.pending.filter(x => x.id !== id);
    if (o.side === 'B') {
      state.cash += o.frozen;
    } else {
      const p = state.positions[o.secid];
      if (p) p.frozen = Math.max((p.frozen || 0) - o.shares, 0);
    }
    state.orders.unshift({ t: o.t, orderId: o.id, side: o.side, secid: o.secid, name: o.name,
      price: o.price, shares: o.shares, fee: 0, status: '已撤单' });
    return { err: null };
  },

  commitLocalOrder() {
    this.save();
    this.render();
    if (typeof UserMod !== 'undefined') {
      UserMod.refreshAccount();
      UserMod.renderOrders();
    }
  },

  async submitOrder(change, originalId) {
    const session = this.sync.session;
    if (!UserMod.isLogin() || !this.canEdit() || !session || session.pending || session.saving) {
      return { err: '模拟盘存档正在同步，请确认登录后重试' };
    }
    const draft = structuredClone(this.state);
    if (originalId) {
      const original = this.cancelInState(draft, originalId);
      if (original.err) return original;
    }
    const result = change(draft);
    if (result.err) return result;
    if (!await this.sync.replace('state', { state: draft })) {
      return { err: '存档未确认，请检查委托记录后重试' };
    }
    return result;
  },

  // 初始资产重置：清空持仓 / 委托 / 成交 / 资金曲线，资金恢复到初始值（可自定义）
  async reset(capital, revision) {
    if (!this.canEdit()) {
      this.sync.notify('模拟盘存档正在同步，请稍后重试');
      return false;
    }
    const cap = Number(capital);
    const use = (isFinite(cap) && cap >= 10000) ? Math.round(cap) : this.DEFAULT_CAPITAL;
    const state = this.freshState({ cash: use, capital: use });
    if (this.sync.session) return this.sync.replace('state', { reset: true, state }, revision);
    this.state = state;
    this.save();
    this.render();
    if (typeof UserMod !== 'undefined') UserMod.refreshAccount();
    return true;
  },

  totalMarketValue() {
    let mv = 0;
    for (const p of Object.values(this.state.positions)) mv += p.mktValue ?? (p.price || 0) * p.shares;
    return mv;
  },

  frozenCash() {
    return this.state.pending.reduce((total, order) => total + (order.side === 'B' ? Number(order.frozen) || 0 : 0), 0);
  },

  totalAssets() {
    return this.state.cash + this.frozenCash() + this.totalMarketValue();
  },

  // 买入：提交限价委托，冻结资金后进入队列排队等待撮合；当日买入 T+1 锁定
  // book：{preClose, name}（来自 /api/orderbook，仅用于涨跌停校验）
  buy(secid, name, price, shares, book, state = this.state) {
    if (App.isIndexSecid(secid)) return { err: '指数不支持模拟委托，请先选择个股' };
    if (!this.canEdit()) return { err: '模拟盘存档正在同步，请稍后重试' };
    this.newDay(state);
    if (!isFinite(price) || price <= 0) return { err: '委托价格无效' };
    if (!Number.isSafeInteger(shares) || shares <= 0) return { err: '委托数量无效' };
    // 数量规则：科创板 688 买入 200 股起（可 1 股递增），其余须为 100 股整数倍
    if (/^688/.test(secid.split('.')[1] || '')) {
      if (shares < 200) return { err: '科创板买入须 200 股起' };
    } else if (shares % 100 !== 0) return { err: '数量须为 100 的整数倍' };
    // 涨跌停限制：委托价须在涨跌停区间内
    const lim = this.limitRange(secid, name, book?.f60 ?? book?.preClose);
    if (!lim) return { err: '暂时无法核对涨跌停，请重试' };
    if (price > lim.up || price < lim.down) {
      return { err: `委托价超出涨跌停范围（${lim.down.toFixed(2)} ~ ${lim.up.toFixed(2)}，±${Math.round(lim.pct * 100)}%）` };
    }
    // 资金校验并冻结（按委托价 + 预估费用；成交时按实际成交价重新计费，差额自动多退少补）
    const estFee = this.calcFees(price * shares, 'B');
    const frozen = price * shares + estFee.total;
    if (frozen > state.cash) return { err: `资金不足：需 ${fmtAmount(frozen)}（含手续费 ${estFee.total.toFixed(2)} 元）` };
    state.cash -= frozen;
    const order = {
      id: 'O' + Date.now() + Math.floor(Math.random() * 900 + 100),
      t: Date.now(), side: 'B', secid, name, price, shares, frozen, status: '排队中'
    };
    state.pending.unshift(order);
    if (state === this.state) this.commitLocalOrder();
    return { err: null, queued: true, id: order.id };
  },

  // 卖出：提交限价委托，冻结持仓（T+1 内不可卖）后进入队列排队等待撮合
  sell(secid, name, price, shares, book, state = this.state) {
    if (App.isIndexSecid(secid)) return { err: '指数不支持模拟委托，请先选择个股' };
    if (!this.canEdit()) return { err: '模拟盘存档正在同步，请稍后重试' };
    this.newDay(state);
    const p = state.positions[secid];
    if (!p || p.shares < shares) return { err: '持仓数量不足' };
    if (!isFinite(price) || price <= 0) return { err: '委托价格无效' };
    if (!Number.isSafeInteger(shares) || shares <= 0) return { err: '委托数量无效' };
    // 卖出：须 100 股整数倍，或一次性清仓零股（实盘规则）
    if (shares % 100 !== 0 && shares !== p.shares) return { err: '卖出数量须为 100 的整数倍，或一次性全部卖出' };
    // T+1：当日买入不可卖
    const canSell = this.sellable(secid, state);
    if (shares > canSell) {
      const reason = (p.t1Date === this.todayStr() && p.todayBuy)
        ? `当日买入 ${(p.todayBuy || 0)} 股 T+1 锁定`
        : '存在未成交的卖出委托占用持仓';
      return { err: `可卖数量不足：${reason}，当前可卖 ${canSell} 股` };
    }
    const lim = this.limitRange(secid, name, book?.f60 ?? book?.preClose);
    if (!lim) return { err: '暂时无法核对涨跌停，请重试' };
    if (price > lim.up || price < lim.down) {
      return { err: `委托价超出涨跌停范围（${lim.down.toFixed(2)} ~ ${lim.up.toFixed(2)}，±${Math.round(lim.pct * 100)}%）` };
    }
    p.frozen = (p.frozen || 0) + shares;   // 冻结：排队期间这部分持仓不可再卖
    const order = {
      id: 'O' + Date.now() + Math.floor(Math.random() * 900 + 100),
      t: Date.now(), side: 'S', secid, name, price, shares, status: '排队中'
    };
    state.pending.unshift(order);
    if (state === this.state) this.commitLocalOrder();
    return { err: null, queued: true, id: order.id };
  },

  // 每个交易日记一个净值点
  snapshot() {
    const today = this.todayStr();
    const total = this.totalAssets();
    const arr = this.state.equity;
    const last = arr[arr.length - 1];
    const point = { d: today, v: total, r: total ? this.totalMarketValue() / total : 0 };
    if (last && last.d === today) arr[arr.length - 1] = point;
    else arr.push(point);
    if (arr.length > 365) arr.shift();
    const now = Date.now();
    const intraday = this.state.intraday;
    const previous = intraday.at(-1);
    if (previous && this.marketClock(previous.t).toISOString().slice(0, 10) !== today) intraday.length = 0;
    if (intraday.length && now - previous.t < 60000) intraday[intraday.length - 1] = { ...point, t: previous.t };
    else intraday.push({ ...point, t: now });
    if (intraday.length > 300) intraday.shift();
  },

  // 刷新持仓/挂单现价，并按最新价撮合排队中的委托
  async refreshPrices() {
    await this.sync.refresh();
    if (!this.canEdit()) return;
    const state = this.state;
    const codes = [...new Set([
      ...Object.keys(this.state.positions),
      ...this.state.pending.map(o => o.secid)
    ])];
    if (!codes.length) { this.render(); return; }
    const j = await API.ulist(codes.join(','));
    if (state !== this.state) return;
    if (j.code === 0) {
      const ticks = {};
      j.list.forEach(s => {
        const secid = (s.f13 === 1 ? '1.' : '0.') + s.f12;
        if (s.f2 && !isNaN(s.f2)) {
          ticks[secid] = s.f2;
          const p = this.state.positions[secid];
          if (p) {
            p.price = s.f2;
            p.mktValue = p.shares * s.f2;
            p.name = s.f14;
          }
        }
      });
      const filled = this.matchAll(ticks);
      const lastPoint = this.state.intraday.at(-1);
      if (!filled && this.isTradeTime() && Object.keys(this.state.positions).some(secid => ticks[secid])
        && (!lastPoint || Date.now() - lastPoint.t >= 60000)
        && (lastPoint?.d !== this.todayStr() || lastPoint.v !== this.totalAssets())) {
        this.snapshot();
        this.save();
      }
    }
    this.render();
  },

  render() {
    // 账户头
    let pnl = 0, pnlPct = 0;
    for (const code in this.state.positions) {
      const p = this.state.positions[code];
      pnl += (p.price - p.cost) * p.shares;
    }
    const costSum = Object.values(this.state.positions).reduce((s, p) => s + p.cost * p.shares, 0);
    pnlPct = costSum ? pnl / costSum * 100 : 0;
    document.getElementById('acc-total').textContent = fmtAmount(this.totalAssets());
    document.getElementById('acc-cash').textContent = fmtAmount(this.state.cash);
    document.getElementById('acc-frozen').textContent = fmtAmount(this.frozenCash());
    const el = document.getElementById('acc-pnl');
    el.textContent = fmtAmount(pnl) + (costSum ? ` (${pnlPct > 0 ? '+' : ''}${pnlPct.toFixed(2)}%)` : '');
    el.className = 'num ' + cls(pnl);

    // 持仓表
    const posRows = Object.entries(this.state.positions).map(([secid, p]) => {
      const d = p.price - p.cost, dp = (p.price - p.cost) / p.cost * 100;
      return `<tr data-secid="${secid}" data-code="${secid.split('.')[1]}" data-name="${p.name}">
        <td>${secid.split('.')[1]}</td><td class="wl-name">${p.name}</td>
        <td class="num">${p.shares}</td>
        <td class="num">${this.sellable(secid)}${p.frozen ? `（冻结 ${p.frozen} 股）` : ''}</td>
        <td class="num">${fmtNum(p.cost)}</td>
        <td class="num ${cls(p.price - p.cost)}">${fmtNum(p.price)}</td>
        <td class="num">${fmtAmount(p.mktValue)}</td>
        <td class="num ${cls(d)}">${fmtAmount(d)}</td>
        <td class="num ${cls(d)}">${fmtPct(dp)}</td>
      </tr>`;
    }).join('');
    document.getElementById('position-table').innerHTML =
      `<thead><tr><th>代码</th><th>名称</th><th>持仓</th><th>可用</th><th>成本</th><th>现价</th><th>市值</th><th>盈亏</th><th>盈亏%</th></tr></thead><tbody>${posRows || '<tr><td colspan="9" style="text-align:center;color:var(--dim)">暂无持仓</td></tr>'}</tbody>`;
    bindRowSelect(document.getElementById('position-table'));

    // 成交记录
    const formatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    const logRows = this.state.trades.slice(0, 30).map(t => {
      const time = Number.isFinite(t.t) ? formatter.format(t.t) : '—';
      return `<tr data-secid="${t.secid}" data-name="${t.name}"><td class="num">${time}</td>
        <td class="${t.side === 'B' ? 'up' : 'down'}">${t.side === 'B' ? '买入' : '卖出'}</td>
        <td class="num">${t.secid.split('.')[1]}</td><td class="wl-name">${t.name}</td>
        <td class="num">${t.price.toFixed(2)}</td><td class="num">${t.shares}</td>
        <td class="num">${fmtAmount(t.price * t.shares)}</td>
        <td class="num">${t.fee != null ? t.fee.toFixed(2) : '--'}</td></tr>`;
    }).join('');
    document.getElementById('trade-log').innerHTML =
      `<thead><tr><th>时间</th><th>方向</th><th>代码</th><th>名称</th><th>价格</th><th>数量</th><th>金额</th><th>费用</th></tr></thead><tbody>${logRows || '<tr><td colspan="8" style="text-align:center;color:var(--dim)">暂无成交</td></tr>'}</tbody>`;

    this.drawEquity();
  },

  drawEquity() {
    const canvas = document.getElementById('equity-canvas');
    const parent = canvas.parentElement;
    const W = parent.clientWidth, H = parent.clientHeight - 28;
    if (W <= 0 || H <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.height = H + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const arr = this.state.equity;
    ctx.clearRect(0, 0, W, H);
    if (arr.length < 2) {
      ctx.fillStyle = '#7a8499'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('交易日累积后生成资金曲线（初始资金 100 万）', W / 2, H / 2);
      return;
    }
    const base = 1000000;
    const upperStep = 500000;
    const lowerStep = 100000;
    const upperNear = upperStep * 0.2;
    const lowerNear = lowerStep * 0.2;
    const padLeft = 8, padRight = 8, padTop = 18, padBottom = 24;
    const vs = arr.map(a => Number(a.v));
    const min = Math.min(...vs), max = Math.max(...vs);
    const guides = [{ value: base, color: '#f3c64e', dash: [7, 5], width: 1.8 }];
    for (let value = 1500000; value <= max + upperNear; value += upperStep) {
      guides.push({ value, color: 'rgba(255,255,255,.38)', dash: [5, 5], width: 1 });
    }
    for (let value = 900000; value >= min - lowerNear; value -= lowerStep) {
      guides.push({ value, color: 'rgba(255,255,255,.38)', dash: [5, 5], width: 1 });
    }
    const guideValues = guides.map(guide => guide.value);
    const rangeMin = Math.min(min, base, ...guideValues);
    const rangeMax = Math.max(max, base, ...guideValues);
    const rangePadding = Math.max((rangeMax - rangeMin) * 0.08, lowerStep);
    const scaleMin = rangeMin - rangePadding;
    const scaleMax = rangeMax + rangePadding;
    const plotWidth = W - padLeft - padRight;
    const plotHeight = H - padTop - padBottom;
    const x = i => padLeft + i / (arr.length - 1) * plotWidth;
    const y = v => padTop + (scaleMax - v) / (scaleMax - scaleMin) * plotHeight;

    guides.forEach(guide => {
      ctx.save();
      ctx.strokeStyle = guide.color;
      ctx.lineWidth = guide.width;
      ctx.setLineDash(guide.dash);
      ctx.beginPath();
      ctx.moveTo(padLeft, y(guide.value));
      ctx.lineTo(W - padRight, y(guide.value));
      ctx.stroke();
      ctx.restore();
    });

    ctx.fillStyle = '#7a8499'; ctx.font = '11px Consolas'; ctx.textAlign = 'left';
    ctx.fillText(Math.round(scaleMax / 1e4) + 'W', 2, padTop + 4);
    ctx.fillText(Math.round(scaleMin / 1e4) + 'W', 2, H - padBottom + 4);
    guides.forEach(guide => {
      ctx.fillStyle = guide.value === base ? '#f3c64e' : '#a9b3c2';
      ctx.fillText(Math.round(guide.value / 1e4) + 'W', 2, y(guide.value) + 4);
    });
    // 曲线：整体相对初始资金红/绿
    const up = vs[vs.length - 1] >= vs[0];
    ctx.strokeStyle = up ? '#ef4444' : '#22c55e';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    arr.forEach((a, i) => i === 0 ? ctx.moveTo(x(i), y(a.v)) : ctx.lineTo(x(i), y(a.v)));
    ctx.stroke();
    // 日期固定放在图表底部，末点金额保留在曲线末端附近。
    ctx.fillStyle = '#7a8499'; ctx.textAlign = 'left';
    ctx.fillText(arr[0].d, padLeft, H - 4);
    ctx.textAlign = 'right';
    ctx.fillText(arr[arr.length - 1].d, W - padRight, H - 4);
    const lastY = Math.max(padTop + 12, Math.min(H - padBottom - 4, y(vs[vs.length - 1]) - 6));
    ctx.fillText(fmtAmount(vs[vs.length - 1]), W - padRight, lastY);
  }
};
