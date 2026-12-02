// ===== 让 MACD / KDJ 也能「设置参数个数」=====
// klinecharts 内置模板只读取 calcParams 的前 3 个值，多填的参数不会生效。
// 这里用同名模板覆盖：每 3 个参数为一组（MACD：快/慢/信号；KDJ：N/M1/M2），
// 末组不足 3 个时用默认值补齐；1 组时算法/图例/红绿柱与内置完全一致，
// 2 组以上在同一窗格叠加多套曲线，所有参数都真实参与计算。
(function registerVariableParamTemplates() {
  const K = window.klinecharts;
  if (!K || typeof K.registerIndicator !== 'function') return;
  const PT = K.PolygonType || { Stroke: 'stroke', Fill: 'fill' };
  const groupCount = p => Math.max(1, Math.ceil((p || []).length / 3));

  // 与内置 MACD 柱一致：涨红跌绿，柱体变长画空心、缩短画实心
  const macdBarStyles = (data, ind, def) => {
    const cur = (data.current && data.current.indicatorData) || {};
    const prev = (data.prev && data.prev.indicatorData) || {};
    const v = cur.macd0 == null ? Number.MIN_SAFE_INTEGER : cur.macd0;
    const pv = prev.macd0 == null ? Number.MIN_SAFE_INTEGER : prev.macd0;
    const own = (ind.styles && ind.styles.bars && ind.styles.bars[0]) || {};
    const dft = (def && def.bars && def.bars[0]) || {};
    const color = v > 0 ? (own.upColor || dft.upColor)
      : v < 0 ? (own.downColor || dft.downColor)
      : (own.noChangeColor || dft.noChangeColor);
    return { style: pv < v ? PT.Stroke : PT.Fill, color, borderColor: color };
  };

  K.registerIndicator({
    name: 'MACD', shortName: 'MACD', calcParams: [12, 26, 9],
    figures: [
      { key: 'dif0', title: 'DIF: ', type: 'line' },
      { key: 'dea0', title: 'DEA: ', type: 'line' },
      { key: 'macd0', title: 'MACD: ', type: 'bar', baseValue: 0, styles: macdBarStyles }
    ],
    regenerateFigures(p) {
      const out = [];
      for (let g = 0; g < groupCount(p); g++) {
        const s = g ? String(g + 1) : '';
        out.push({ key: 'dif' + g, title: 'DIF' + s + ': ', type: 'line' });
        out.push({ key: 'dea' + g, title: 'DEA' + s + ': ', type: 'line' });
        out.push(g === 0
          ? { key: 'macd0', title: 'MACD: ', type: 'bar', baseValue: 0, styles: macdBarStyles }
          : { key: 'macd' + g, title: 'MACD' + s + ': ', type: 'line' });
      }
      return out;
    },
    calc(list, ind) {
      const p = (ind.calcParams && ind.calcParams.length) ? ind.calcParams : [12, 26, 9];
      const groups = [];
      for (let g = 0; g < groupCount(p); g++) {
        groups.push([
          p[g * 3] || 12,
          p[g * 3 + 1] || 26,
          p[g * 3 + 2] || 9
        ]);
      }
      const st = groups.map(() => ({ sum: 0, es: null, el: null, difSum: 0, dea: null }));
      return list.map((k, i) => {
        const close = k.close, out = {};
        groups.forEach(([s, l, m], g) => {
          const x = st[g];
          x.sum += close;
          if (i >= s - 1) x.es = i > s - 1 ? (2 * close + (s - 1) * x.es) / (s + 1) : x.sum / s;
          if (i >= l - 1) x.el = i > l - 1 ? (2 * close + (l - 1) * x.el) / (l + 1) : x.sum / l;
          const c = Math.max(s, l);
          if (i >= c - 1 && x.es != null && x.el != null) {
            const dif = x.es - x.el;
            out['dif' + g] = dif;
            x.difSum += dif;
            if (i >= c + m - 2) {
              x.dea = i > c + m - 2 ? (2 * dif + x.dea * (m - 1)) / (m + 1) : x.difSum / m;
              out['dea' + g] = x.dea;
              out['macd' + g] = 2 * (dif - x.dea);
            }
          }
        });
        return out;
      });
    }
  });

  K.registerIndicator({
    name: 'KDJ', shortName: 'KDJ', calcParams: [9, 3, 3],
    figures: [
      { key: 'k0', title: 'K: ', type: 'line' },
      { key: 'd0', title: 'D: ', type: 'line' },
      { key: 'j0', title: 'J: ', type: 'line' }
    ],
    regenerateFigures(p) {
      const out = [];
      for (let g = 0; g < groupCount(p); g++) {
        const s = g ? String(g + 1) : '';
        out.push({ key: 'k' + g, title: 'K' + s + ': ', type: 'line' });
        out.push({ key: 'd' + g, title: 'D' + s + ': ', type: 'line' });
        out.push({ key: 'j' + g, title: 'J' + s + ': ', type: 'line' });
      }
      return out;
    },
    calc(list, ind) {
      const p = (ind.calcParams && ind.calcParams.length) ? ind.calcParams : [9, 3, 3];
      const groups = [];
      for (let g = 0; g < groupCount(p); g++) {
        groups.push([
          p[g * 3] || 9,
          p[g * 3 + 1] || 3,
          p[g * 3 + 2] || 3
        ]);
      }
      const prev = groups.map(() => ({ k: 50, d: 50 }));
      return list.map((k, i) => {
        const out = {};
        groups.forEach(([N, M1, M2], g) => {
          if (i < N - 1) return;
          let hi = -Infinity, lo = Infinity;
          for (let j = i - N + 1; j <= i; j++) {
            if (list[j].high > hi) hi = list[j].high;
            if (list[j].low < lo) lo = list[j].low;
          }
          const rsv = (k.close - lo) / (hi === lo ? 1 : hi - lo) * 100;
          const kv = ((M1 - 1) * prev[g].k + rsv) / M1;
          const dv = ((M2 - 1) * prev[g].d + kv) / M2;
          out['k' + g] = kv;
          out['d' + g] = dv;
          out['j' + g] = 3 * kv - 2 * dv;
          prev[g] = { k: kv, d: dv };
        });
        return out;
      });
    }
  });
})();

// ===== 指标目录：主图 5 个 + 副图 19 个 =====
// 名称与默认 calcParams 均实测自 klinecharts v9.8.12（getSupportedIndicators + 实例读取）。
// series=price 的指标放主图，series=normal/volume 的放副图；
// SAR（点状图）、AVP / PVT（无可调参数）未纳入，避免参数行出现空组。
// min/max 为允许的参数个数：仅 MA/VOL/MACD/KDJ/RSI/BIAS/WR 的模板会随参数个数
// 重生成曲线，其余指标个数固定（仍可改数值与每条线颜色），界面会如实标注「固定」。
const IND_GROUPS = [
  { id: 'all', label: '全部' },
  { id: 'user', label: '用户' },
  { id: 'common', label: '常用指标' },
  { id: 'trend', label: '趋势型' },
  { id: 'osc', label: '超买超卖型' },
  { id: 'energy', label: '能量型' },
  { id: 'volume', label: '成交量型' },
  { id: 'momentum', label: '动量型' },
  { id: 'market', label: '大势型' },
  { id: 'ma', label: '均线型' },
  { id: 'chart', label: '图表型' },
  { id: 'path', label: '路径型' },
  { id: 'stop', label: '停损型' },
  { id: 'trade', label: '交易型' },
  { id: 'other', label: '其他类型' }
];

const IND_ITEMS = [
  // —— 主图（叠加在 K 线上）——
  { name: 'MA', cn: '均线', py: 'ma jx junxian', kind: 'main',
    groups: ['common', 'trend', 'ma'], desc: '收盘价简单移动平均线，可叠加 1~8 条',
    defaults: [5, 10, 30, 60], min: 1, max: 8, gs: 1,
    extra: [5, 10, 30, 60, 120, 250, 20, 90] },
  { name: 'EMA', cn: '指数均线', py: 'ema zsjx zhishujunxian', kind: 'main',
    groups: ['trend', 'ma'], desc: '指数加权移动平均线', defaults: [6, 12, 20] },
  { name: 'SMA', cn: '移动平均', py: 'sma ydpj yidongpingjun', kind: 'main',
    groups: ['ma'], desc: '平滑移动平均线（周期 / 权重）', defaults: [12, 2], names: ['周期 N', '权重 M'] },
  { name: 'BBI', cn: '多空指标', py: 'bbi dkzb duokongzhibiao', kind: 'main',
    groups: ['trend', 'ma'], desc: '多条均线综合而成的多空分界', defaults: [3, 6, 12, 24] },
  { name: 'BOLL', cn: '布林带', py: 'boll bld bulindai', kind: 'main',
    groups: ['common', 'trend', 'chart'], desc: '布林带上中下轨', defaults: [20, 2], names: ['周期 N', '标准差倍数 K'] },

  // —— 副图 ——
  { name: 'VOL', cn: '成交量', py: 'vol cjl chengjiaoliang', kind: 'sub',
    groups: ['common', 'volume', 'trade', 'chart'], desc: '成交量柱 + 量均线（0 条均线则只留量柱）',
    defaults: [5, 10, 20], min: 0, max: 6, gs: 1, extra: [5, 10, 20, 30, 60, 120] },
  { name: 'MACD', cn: '指数平滑异同移动平均', py: 'macd zsph', kind: 'sub',
    groups: ['common', 'trend', 'momentum'], desc: 'DIF / DEA / MACD 柱，每 3 个参数一组可叠加多套',
    defaults: [12, 26, 9], min: 3, max: 9, gs: 3,
    extra: [12, 26, 9, 5, 10, 5, 19, 39, 9], names: ['短期 EMA', '长期 EMA', 'DEA 周期'] },
  { name: 'KDJ', cn: '随机指标', py: 'kdj sjzb suijizhibiao', kind: 'sub',
    groups: ['common', 'osc'], desc: 'K / D / J 线，每 3 个参数一组可叠加多套',
    defaults: [9, 3, 3], min: 3, max: 9, gs: 3,
    extra: [9, 3, 3, 19, 3, 3, 5, 3, 3], names: ['RSV 周期 N', 'K 平滑 M1', 'D 平滑 M2'] },
  { name: 'RSI', cn: '相对强弱指标', py: 'rsi xdqrzb xiangduiqiangruo', kind: 'sub',
    groups: ['common', 'osc', 'momentum'], desc: '相对强弱，可设 1~6 条不同周期',
    defaults: [6, 12, 24], min: 1, max: 6, gs: 1, extra: [6, 12, 24, 7, 14, 28] },
  { name: 'BIAS', cn: '乖离率', py: 'bias gll guaililv', kind: 'sub',
    groups: ['common', 'osc'], desc: '收盘价与均线偏离程度，可设 1~6 条',
    defaults: [6, 12, 24], min: 1, max: 6, gs: 1, extra: [6, 12, 24, 5, 10, 20] },
  { name: 'WR', cn: '威廉指标', py: 'wr wlnzb weilianzhibiao', kind: 'sub',
    groups: ['common', 'osc', 'stop'], desc: '威廉超买超卖，可设 1~6 条',
    defaults: [6, 10, 14], min: 1, max: 6, gs: 1, extra: [6, 10, 14, 5, 10, 20] },
  { name: 'CCI', cn: '顺势指标', py: 'cci sszb shunshizhibiao', kind: 'sub',
    groups: ['common', 'osc', 'stop'], desc: '商品价格与统计平均的偏离', defaults: [20] },
  { name: 'PSY', cn: '心理线', py: 'psy xll xinlixian', kind: 'sub',
    groups: ['osc', 'market', 'trade'], desc: '上涨天数占比与均线', defaults: [12, 6], names: ['周期 N', '均线 M'] },
  { name: 'DMI', cn: '动向指标', py: 'dmi dxzb dongxiangzhibiao', kind: 'sub',
    groups: ['trend', 'path', 'market'], desc: '+DI / -DI / ADX / ADXR', defaults: [14, 6], names: ['周期 N', '平滑 M'] },
  { name: 'DMA', cn: '平行线差指标', py: 'dma pxc pingxingxiancha', kind: 'sub',
    groups: ['trend', 'ma', 'momentum'], desc: '两条均线之差及其平滑线', defaults: [10, 50, 10], names: ['短期', '长期', '平滑'] },
  { name: 'TRIX', cn: '三重指数平滑', py: 'trix sczs sanchongzhishu', kind: 'sub',
    groups: ['trend', 'path', 'momentum'], desc: '三重指数平滑均线变化率', defaults: [12, 9], names: ['周期 N', '平滑 M'] },
  { name: 'MTM', cn: '动量指标', py: 'mtm dlzb dongliangzhibiao', kind: 'sub',
    groups: ['trend', 'momentum'], desc: '价格动量及其均线', defaults: [12, 6], names: ['周期 N', '平滑 M'] },
  { name: 'ROC', cn: '变动率', py: 'roc bdl biandonglv', kind: 'sub',
    groups: ['trend', 'momentum'], desc: '价格变动速率及其均线', defaults: [12, 6], names: ['周期 N', '平滑 M'] },
  { name: 'BRAR', cn: '情绪指标', py: 'brar qxzb qingxuzhibiao', kind: 'sub',
    groups: ['energy', 'market', 'other'], desc: '买卖意愿强度 BR / AR', defaults: [26] },
  { name: 'CR', cn: '中间意愿指标', py: 'cr zjyy zhongjianyiyuan', kind: 'sub',
    groups: ['energy', 'market', 'path'], desc: '多空力量对比与多条参考均线', defaults: [26, 10, 20, 40, 60] },
  { name: 'VR', cn: '成交量比率', py: 'vr cjlbl chengjiaoliangbilv', kind: 'sub',
    groups: ['energy', 'volume', 'market', 'trade'], desc: '上涨日与下跌日成交量之比', defaults: [26, 6], names: ['周期 N', '平滑 M'] },
  { name: 'EMV', cn: '简易波动指标', py: 'emv jybd jianyibodong', kind: 'sub',
    groups: ['energy', 'other'], desc: '价量结合的简易波动', defaults: [14, 9], names: ['周期 N', '平滑 M'] },
  { name: 'AO', cn: '动量震荡', py: 'ao dlzd dongliangzhendang', kind: 'sub',
    groups: ['energy', 'volume', 'momentum', 'other'], desc: '中值价格动量柱（涨红跌绿）', defaults: [5, 34], names: ['短周期', '长周期'] },
  { name: 'OBV', cn: '能量潮', py: 'obv nlc nengliangchao', kind: 'sub',
    groups: ['energy', 'volume', 'trade', 'other'], desc: '累计能量潮与其均线', defaults: [30] }
];

// 由目录生成 ChartMod.indicatorDefs：保持原有参数/颜色逻辑完全复用
const IND_TEMPLATES = (() => {
  const out = {};
  IND_ITEMS.forEach(it => {
    const fixed = it.min == null;
    out[it.name] = {
      title: it.cn + ' ' + it.name,
      badge: it.kind === 'main' ? '主图' : '副图',
      kind: it.kind, cn: it.cn, py: it.py, desc: it.desc, groups: it.groups,
      defaults: it.defaults.slice(),
      minCount: fixed ? it.defaults.length : it.min,
      maxCount: fixed ? it.defaults.length : it.max,
      groupSize: it.gs || 1,
      maxVal: 250,
      extraValues: it.extra || it.defaults.concat(it.defaults.map(v => v + 1)),
      names: it.names || null,
      hint: it.desc + '；默认参数 ' + it.defaults.join(', ') +
        (fixed ? '（个数固定）' : '（可设 ' + it.min + '~' + it.max + ' 个）')
    };
  });
  return out;
})();
const IND_BY_NAME = name => IND_TEMPLATES[name] || null;
const IND_DEFAULT_CONFIG = () => ({ main: 'MA', subs: ['VOL', 'MACD', 'KDJ'] });

// ===== 画线「精确值」标签模板 =====
// 在「线段 / 水平线 / 斐波那契」的绘制过程中，用户把某个点设成两位小数后，
// 在价格轴上挂一个锁定、不可拖动的黄底标签，让设定值在图上可见。
// totalStep:2 → 传 1 个点即绘制完成，不会进入交互式绘制状态。
(function registerPreciseTagOverlay() {
  const K = window.klinecharts;
  if (!K || typeof K.registerOverlay !== 'function') return;
  const fmt = v => Number.isFinite(+v) ? (+v).toFixed(2) : '';
  const tagStyle = {
    color: '#1b2433', size: 11, weight: 'bold', backgroundColor: '#facc15',
    paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 2
  };
  K.registerOverlay({
    name: 'preciseTag',
    totalStep: 2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures({ overlay, coordinates }) {
      if (!coordinates || !coordinates.length) return [];
      const p = overlay && overlay.points && overlay.points[0];
      if (!p || !Number.isFinite(+p.value)) return [];
      // 端点小黄点：标出精确值所在位置（忽略事件，不参与选中/拖动）
      return [{
        type: 'circle', ignoreEvent: true,
        attrs: { x: coordinates[0].x, y: coordinates[0].y, r: 3 },
        styles: { color: '#facc15', borderColor: '#facc15', borderSize: 1 }
      }];
    },
    createYAxisFigures({ overlay, coordinates, bounding, yAxis }) {
      if (!coordinates || !coordinates.length) return [];
      const p = overlay && overlay.points && overlay.points[0];
      if (!p || !Number.isFinite(+p.value)) return [];
      const left = !!(yAxis && yAxis.isFromZero && yAxis.isFromZero());
      return [{
        type: 'text', ignoreEvent: true,
        attrs: {
          x: left ? 0 : bounding.width, y: coordinates[0].y,
          text: fmt(p.value), align: left ? 'left' : 'right', baseline: 'middle'
        },
        styles: tagStyle
      }];
    }
  });
})();

// 图表模块：K线(klinecharts) + 分时图(自绘 canvas)
const ChartMod = {
  chart: null,
  mode: 'kline',   // 'kline' | 'trends'
  klt: '101',
  secid: null,
  symbolName: '',
  // 一个主图指标 + 1~3 个副图指标；指标名互不重复，可直接作为参数/颜色的 key
  config: null,
  paneIds: {},          // 指标名 → 窗格 id（主图恒为 'candle_pane'）
  userDragged: false,   // 用户是否手动调过窗格高度（调过后不再自动覆盖）
  lastKline: null,      // 最近一次 K 线数据，供主图参数行显示开高低收摘要
  minlineDate: null,    // 当前显示的是「某个历史交易日的分时」时为该日期，实时分时/K线时为 null
  _prevKlt: null,       // 进入历史分时前的周期，用于 ESC 返回

  // 指标模板库（24 个）：defaults / minCount / maxCount / groupSize / names / hint
  indicatorDefs: IND_TEMPLATES,
  indicatorParams: null,
  indicatorColors: null,   // 每个指标按「参数索引」保存线条颜色，null = 用图表默认色

  // ===== 窗格配置的读取、校验与持久化 =====
  loadConfig() {
    this.config = IND_DEFAULT_CONFIG();
    try {
      const raw = JSON.parse(localStorage.getItem('tdx_pane_config') || 'null');
      const c = this.validateConfig(raw);
      if (c) this.config = c;
    } catch (e) {}
    return this.config;
  },
  validateConfig(c) {
    if (!c || typeof c !== 'object') return null;
    const main = IND_TEMPLATES[c.main] && IND_TEMPLATES[c.main].kind === 'main' ? c.main : null;
    const raw = Array.isArray(c.subs) ? c.subs : [];
    const subs = [];
    raw.forEach(n => {
      if (IND_TEMPLATES[n] && IND_TEMPLATES[n].kind === 'sub' && !subs.includes(n) && subs.length < 3) subs.push(n);
    });
    if (!main || !subs.length) return null;
    return { main, subs };
  },
  saveConfig() {
    try { localStorage.setItem('tdx_pane_config', JSON.stringify(this.config)); } catch (e) {}
  },
  // 当前真正挂到图上的指标：主图在最前，副图按 1/2/3 顺序
  activeNames() { return [this.config.main].concat(this.config.subs); },
  paneIdOf(name) {
    if (!this.config) this.loadConfig();
    return this.paneIds[name] || (name === this.config.main ? 'candle_pane' : null);
  },

  // ===== 每条线的颜色 =====
  // 绘制时按 figures 顺序取色：MA / VOL / KDJ 每个参数对应一条 line；
  // MACD 第一组第 3 个参数对应的是柱状图（正值柱色），其余都是 line。
  // 这里返回参数 i 对应的「第几条线 / 第几根柱」，供 colorStylesFor 和色块显示共用。
  colorSlots(name, count) {
    const out = [];
    let lineIdx = 0, barIdx = 0;
    for (let i = 0; i < count; i++) {
      // MACD 第 3 个参数对应柱；AO 只有柱，第 1 个色块即柱色
      if ((name === 'MACD' && i === 2) || (name === 'AO' && i === 0))
        out.push({ type: 'bar', idx: barIdx++ });
      else out.push({ type: 'line', idx: lineIdx++ });
    }
    return out;
  },
  // 图表内置默认调色板（橙/紫/蓝/粉/青…），用于色块显示与恢复默认
  defaultLinePalette() {
    try {
      const p = this.chart.getStyles().indicator.lines;
      if (Array.isArray(p) && p.length) return p.map(x => x.color);
    } catch (e) {}
    return ['#FF9600', '#935EBD', '#1677FF', '#E11D74', '#01C5C4'];
  },
  // 色块该显示什么颜色：自定义色优先，否则显示当前这条线的默认色
  displayColor(name, i) {
    const own = (this.indicatorColors && this.indicatorColors[name]) || [];
    if (own[i]) return own[i];
    const slot = this.colorSlots(name, (this.indicatorParams[name] || []).length)[i];
    if (!slot) return '#7dd3fc';
    if (slot.type === 'bar') {
      try { return this.chart.getStyles().indicator.bars[0].upColor || '#ef4444'; } catch (e) { return '#ef4444'; }
    }
    const pal = this.defaultLinePalette();
    return pal[slot.idx % pal.length];
  },
  loadIndicatorColors() {
    const c = {};
    Object.keys(this.indicatorDefs).forEach(n => { c[n] = []; });
    try {
      const saved = JSON.parse(localStorage.getItem('tdx_ind_colors') || '{}');
      Object.keys(c).forEach(n => {
        if (Array.isArray(saved[n]))
          c[n] = saved[n].slice(0, this.indicatorDefs[n].maxCount)
            .map(v => (/^#[0-9a-fA-F]{6}$/.test(v) ? v : null));
      });
    } catch (e) {}
    this.indicatorColors = c;
    return c;
  },
  saveIndicatorColors() {
    try { localStorage.setItem('tdx_ind_colors', JSON.stringify(this.indicatorColors)); } catch (e) {}
  },
  // null 表示恢复该条线的默认色
  setIndicatorColor(name, i, color) {
    if (!this.indicatorColors) this.loadIndicatorColors();
    if (!this.indicatorColors[name]) return;
    this.indicatorColors[name][i] = (/^#[0-9a-fA-F]{6}$/.test(color) ? color : null);
    this.saveIndicatorColors();
    this.applyIndicatorColors();
  },
  resetIndicatorColors() {
    Object.keys(this.indicatorDefs).forEach(n => { this.indicatorColors[n] = []; });
    this.saveIndicatorColors();
    this.applyIndicatorColors();
  },
  // 为某个指标构造完整的 styles（含默认样式字段），只替换用户指定的颜色。
  // 传完整数组是为了让「恢复默认」也能覆盖掉之前写入的颜色。
  colorStylesFor(name, count) {
    if (!this.chart || !this.indicatorColors) return null;
    let base;
    try { base = this.chart.getStyles().indicator; } catch (e) { return null; }
    const lineBase = base.lines || [], barBase = base.bars || [];
    if (!lineBase.length) return null;
    const slots = this.colorSlots(name, count);
    const lineCount = slots.reduce((m, s) => s.type === 'line' ? Math.max(m, s.idx + 1) : m, 0);
    const lines = [];
    for (let k = 0; k < lineCount; k++) lines.push(Object.assign({}, lineBase[k % lineBase.length]));
    const styles = { lines };
    if (name === 'MACD' || name === 'AO') {
      // 柱状指标：保留完整的涨跌样式，只覆盖用户指定的正值柱颜色
      const bars = [Object.assign({}, barBase[0] || {})];
      slots.forEach((s, i) => {
        const c = (this.indicatorColors[name] || [])[i];
        if (s.type === 'bar' && c) bars[s.idx].upColor = c;
      });
      styles.bars = bars;
    }
    slots.forEach((s, i) => {
      const c = (this.indicatorColors[name] || [])[i];
      if (s.type === 'line' && c) lines[s.idx].color = c;
    });
    return styles;
  },
  // 只更新颜色（不改参数）：逐指标按 paneId 精准 overrideIndicator({styles})
  applyIndicatorColors() {
    if (!this.chart || !this.indicatorColors || !this.indicatorParams) return;
    this.activeNames().forEach(name => {
      const styles = this.colorStylesFor(name, (this.indicatorParams[name] || []).length);
      if (styles) {
        try { this.chart.overrideIndicator({ name, styles }, this.paneIdOf(name)); } catch (e) {}
      }
    });
  },

  // 读取本地保存的参数；坏数据自动回退默认值
  loadIndicatorParams() {
    const p = {};
    Object.keys(this.indicatorDefs).forEach(n => { p[n] = this.indicatorDefs[n].defaults.slice(); });
    try {
      const saved = JSON.parse(localStorage.getItem('tdx_ind_params') || '{}');
      Object.keys(p).forEach(n => {
        if (Array.isArray(saved[n]) && this.validateIndicatorParams(n, saved[n]).ok) p[n] = saved[n].slice();
      });
    } catch (e) {}
    this.indicatorParams = p;
    return p;
  },
  saveIndicatorParams() {
    try { localStorage.setItem('tdx_ind_params', JSON.stringify(this.indicatorParams)); } catch (e) {}
  },
  validateIndicatorParams(name, arr) {
    const d = this.indicatorDefs[name];
    if (!d) return { ok: false, msg: '未知指标 ' + name };
    if (!Array.isArray(arr)) return { ok: false, msg: '参数格式错误' };
    if (arr.length < d.minCount || arr.length > d.maxCount)
      return { ok: false, msg: d.title + ' 参数个数须在 ' + d.minCount + '~' + d.maxCount + ' 之间' };
    if (arr.some(v => !Number.isInteger(v) || v < 1 || v > d.maxVal))
      return { ok: false, msg: '每个参数须为 1~' + d.maxVal + ' 的整数' };
    // MACD 每一组都要满足「快线周期 < 慢线周期」，否则该组曲线无意义
    if (name === 'MACD') {
      for (let i = 0; i < arr.length; i += 3) {
        const fast = arr[i], slow = arr[i + 1] == null ? 26 : arr[i + 1];
        if (fast >= slow)
          return { ok: false, msg: '第 ' + (Math.floor(i / 3) + 1) + ' 组 MACD 快线须小于慢线' };
      }
    }
    return { ok: true };
  },
  // 参数个数变化时，新增位置给出合理建议值（已有位置的值保持不变）
  valueForIndex(name, i) {
    const d = this.indicatorDefs[name];
    return (d.extraValues && d.extraValues[i] != null) ? d.extraValues[i]
      : d.defaults[i % d.defaults.length];
  },
  // 解析输入框：兼容中英文逗号、空格、顿号分隔
  parseIndicatorInput(text) {
    const parts = String(text || '').trim().split(/[,，、\s]+/).filter(Boolean);
    if (parts.some(t => !/^\d+$/.test(t))) return null;
    return parts.map(t => parseInt(t, 10));
  },
  // 应用单个指标参数：overrideIndicator 内部会 setCalcParams → 重算 → 刷新图例；
  // 同时把颜色一起写进去，避免改参数个数后自定义颜色被 regenerateFigures 冲掉。
  applyIndicatorParam(name, arr) {
    const v = this.validateIndicatorParams(name, arr);
    if (!v.ok) return v;
    this.indicatorParams[name] = arr.slice();
    if (this.chart) {
      const o = { name, calcParams: arr.slice() };
      const styles = this.colorStylesFor(name, arr.length);
      if (styles) o.styles = styles;
      // 第二参数指定 paneId：同名指标若存在于多个窗格也不会互相覆盖
      this.chart.overrideIndicator(o, this.paneIdOf(name));
    }
    this.saveIndicatorParams();
    return { ok: true };
  },
  resetIndicatorParams() {
    if (!this.chart || !this.indicatorParams) return;
    this.activeNames().forEach(n => {
      const d = this.indicatorDefs[n].defaults.slice();
      this.indicatorParams[n] = d;
      const o = { name: n, calcParams: d };
      const styles = this.colorStylesFor(n, d.length);
      if (styles) o.styles = styles;
      this.chart.overrideIndicator(o, this.paneIdOf(n));
    });
    this.saveIndicatorParams();
  },

  // 副图高度按图表舞台实际高度与「副图个数」共同自适应（正常窗口单窗格约占 17%）；
  // 窗口较矮 / 板块卡片把图表挤矮时自动收窄，保证主图至少还有约 80px。
  subCount() { return this.config ? this.config.subs.length : 3; },
  paneHeight() {
    const el = document.getElementById('chart-container');
    const h = (el && el.clientHeight) || Math.round(window.innerHeight * 0.4);
    const n = Math.max(1, this.subCount());
    // 可分配总高 = 容器 - x轴24 - 分隔条 n×8 - 主图至少56
    const avail = Math.max(0, h - 24 - 8 * n - 56);
    // 下限 24 略高于窗格 minHeight(20)，留出余量，分隔条才拖得动（贴着 minHeight 时库会直接拒绝拖动）
    return Math.max(26, Math.min(84, Math.round(h * 0.17), Math.floor(avail / n)));
  },

  // 恢复默认副图高度：仅由「双击分隔条」触发。
  // 注意：绝不能在 window resize / 切换分时模式时调用，否则会把用户手动拖好的高度覆盖掉。
  resetPaneHeights() {
    if (!this.chart) return;
    const ph = this.paneHeight();
    this.config.subs.forEach(n => {
      const id = this.paneIdOf(n);
      if (id) this.chart.setPaneOptions({ id, height: ph });
    });
    this.chart.resize();
    this.syncParamRows();
  },

  // 四个绘图窗格（不含 x 轴）；指标参数行按它们的 getBounding().top 定位
  drawPanes() {
    if (!this.chart) return [];
    try { return this.chart.getAllDrawPanes().filter(p => p.getId() !== 'x_axis_pane'); }
    catch (e) { return []; }
  },
  // 窗格总高是否被挤出容器：x 轴固定约 24px，绘图区 bottom 不应超过 containerH - 24
  panesOverflow() {
    const el = document.getElementById('chart-container');
    const h = el && el.clientHeight;
    if (!h) return false;
    const ps = this.drawPanes();
    if (ps.length < 1 + this.subCount()) return false;
    const b = ps[ps.length - 1].getBounding();
    return b.top + b.height > h - 22;
  },
  // 容器被板块卡片 / 底部面板挤矮后，库仍按创建时的旧高度排布，最后一个副图会被裁掉。
  // 按比例压缩现有副图并 resize，保留用户拖拽后的相对比例，不重置成默认值。
  fitPanesIfOverflow() {
    if (!this.chart || this._fitting) return false;
    const el = document.getElementById('chart-container');
    const h = el && el.clientHeight;
    if (!h || !this.panesOverflow()) return false;
    const subs = this.drawPanes().slice(1);
    if (subs.length < this.subCount()) return false;
    const total = subs.reduce((a, p) => a + p.getBounding().height, 0) || 1;
    // 主图预留 60px（其 minHeight 为 56），分隔条按实际副图数计，x 轴 24px
    const avail = Math.max(22 * subs.length, h - 24 - 60 - 8 * subs.length);
    this._fitting = true;
    try {
      subs.forEach(p => {
        const ratio = p.getBounding().height / total;
        this.chart.setPaneOptions({ id: p.getId(), height: Math.max(22, Math.round(avail * ratio)) });
      });
      this.chart.resize();
    } catch (e) {}
    this._fitting = false;
    return true;
  },

  // 布局稳定校正：板块卡片等异步内容加载后会挤压 #chart-container，
  // 而 init() 创建窗格时读到的可能是较大的临时高度，导致窗格总高超出容器、
  // 一拖动就触发库的强制重排、主图被压扁。故在容器高度稳定后按真实高度校正；
  // 溢出时按比例压缩（拖拽过也修），未拖拽时再按真实高度恢复默认比例。
  initLayoutWatch() {
    const el = document.getElementById('chart-container');
    if (!el) return;
    let lastH = el.clientHeight, debounce = null;
    const fitNow = () => {
      if (!this.chart) return;
      // 拖拽过：只修溢出（KDJ 被裁），保留用户调整的窗格比例
      if (this.userDragged) { this.fitPanesIfOverflow(); return; }
      // 未拖拽：按容器真实高度重设副图并 resize。
      // 容器变矮时避免四窗格溢出被裁，变高时主图自动拉伸填满，不会留下半屏空白。
      this.resetPaneHeights();
    };
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        if (el.clientHeight !== lastH) {
          lastH = el.clientHeight;
          clearTimeout(debounce);
          debounce = setTimeout(fitNow, 120);
        }
      }).observe(el);
    }
    // 异步内容可能分多批撑开布局，各时间点独立校正（不互相取消）
    [80, 260, 700, 1600, 2800].forEach(ms => setTimeout(fitNow, ms));
  },

  init() {
    const kc = window.klinecharts;
    if (!kc || typeof kc.init !== 'function') {
      console.error('klinecharts 未正确加载，K 线不可用');
      return;
    }
    // klinecharts v9 API：工厂函数为 init（非 createChart）
    this.chart = kc.init('chart-container', {
      // customApi 是 init 的【顶层】选项（源码 setOptions 读 t.customApi），
      // 放在 styles.customApi 下会被静默忽略——此前 00:00 修复因此一直未生效。
      customApi: {
        formatDate(dtf, timestamp, format) {
          const parts = {};
          dtf.formatToParts(new Date(timestamp)).forEach(p => { parts[p.type] = p.value; });
          // 通达信风格月度刻度：年初显示「2026年」，其余月份为裸数字（5、6、7…）
          const monthText = () => {
            const m = parseInt(parts.month, 10);
            return m === 1 ? `${parts.year}年` : String(m);
          };
          if (format === 'YYYY-MM') return monthText();
          // 年份刻度（_optimalTickLabel 在年份边界选中 "YYYY" 格式）：显示「2006年」。
          // 该格式仅用于轴刻度（工具提示用全格式），带「年」后缀不影响其跨年比较逻辑
          if (format === 'YYYY') return `${parts.year}年`;
          // 轴首刻度的初始文本以 "HH:mm" 请求，日K（时间戳 00:00）会得到 "00:00"，
          // 而库靠后续刻度文字的正则形状反推首刻度格式，裸数字形状无匹配 → 00:00 会残留。
          // A股分钟级数据只存在于交易时段（9:30~15:00），不会出现 00:00 时间戳，
          // 故 00:00 必为日/周/月K。且源码中只有首刻度会展示该原始输出 →
          // 返回「2026年」，精确复刻通达信"首刻度标年份"的行为。
          if (format === 'HH:mm' && parts.hour === '00' && parts.minute === '00') return `${parts.year}年`;
          // 全格式（十字光标/工具提示）：复刻库默认实现，仅在末尾恰为 00:00 时剪掉时间部分
          const map = {
            YYYY: parts.year, MM: parts.month, DD: parts.day,
            HH: parts.hour === '24' ? '00' : parts.hour,
            mm: parts.minute, ss: parts.second
          };
          let s = format.replace(/YYYY|MM|DD|HH|mm|ss/g, k => map[k]);
          if (/ 00:00$/.test(s)) s = s.replace(/ 00:00$/, '');
          return s;
        }
      },
      styles: {
        grid: {
          horizontal: { color: '#1c2331' },
          vertical: { color: '#1c2331' }
        },
        candle: {
          bar: {
            upColor: '#ef4444', downColor: '#22c55e',
            upBorderColor: '#ef4444', downBorderColor: '#22c55e',
            upWickColor: '#ef4444', downWickColor: '#22c55e'
          },
          priceMark: {
            high: { color: '#7a8499' },
            low: { color: '#7a8499' },
            last: { upColor: '#ef4444', downColor: '#22c55e' }
          },
          tooltip: {
            // 顶部 OHLC 图例已由主图参数行右端的行情摘要取代，避免文字压在参数行与 K 线上
            showRule: 'none',
            text: { color: '#cfd6e4' },
            rect: { color: '#141a23', borderColor: '#263041' }
          }
        },
        indicator: {
          bars: [{ upColor: '#ef4444', downColor: '#22c55e', noChangeColor: '#7a8499' }],
          lines: [{ colors: ['#eab308', '#f97316', '#a78bfa', '#38bdf8'] }]
        },
        xAxis: { tickText: { color: '#7a8499' } },
        yAxis: { tickText: { color: '#7a8499' } },
        crosshair: {
          horizontal: { text: { backgroundColor: '#334155' } },
          vertical: { text: { backgroundColor: '#334155' } }
        },
        // 分隔条加粗到 8px：既是可见的拖拽带，也保证鼠标命中区不被裁掉；
        // hover/拖动时整条高亮，配合 style.css 的中间小把手提示可伸缩
        separator: {
          size: 8,
          color: '#2a3a52',
          fill: true,
          activeBackgroundColor: 'rgba(96,165,250,.30)'
        }
      }
    });
    // 创建窗格时直接注入已保存的参数与线条颜色（addInstance 会用 calcParams 重生成图例标题）
    this.loadConfig();
    this.loadIndicatorParams();
    this.loadIndicatorColors();
    // 主图：按配置挂一个主图类指标
    this.chart.createIndicator(this.indicatorOption(this.config.main), false,
      { id: 'candle_pane', dragEnabled: true, minHeight: 56 });
    this.paneIds[this.config.main] = 'candle_pane';
    // 副图：按配置顺序创建 1~3 个窗格，每个显式开启拖拽并设定最小高度
    const ph = this.paneHeight();
    this.config.subs.forEach(n => {
      this.paneIds[n] = this.chart.createIndicator(this.indicatorOption(n), false,
        { height: ph, dragEnabled: true, minHeight: 20 });
    });
    this.hideAllLegends();
    this.initLayoutWatch();
    this.initKeyboardCrosshair();
    this.syncParamRows();
  },

  // ===== 键盘十字光标（通达信风格）=====
  // ← 激活（十字光标落在最新K线）并逐根左移；→ 右移，到最新K线再按一次即关闭；
  // Esc 关闭；光标移出可视区自动滚动跟随。激活期间在图上方浮一个 OHLC 信息框，
  // 鼠标在图上一动即退出键盘模式（库自身的鼠标十字光标接管）。
  // 实现走 chart.getChartStore().getTooltipStore().setCrosshair —— 库内鼠标事件
  // 同一条链路，会自动做「x → dataIndex 吸附、轴上时间标签」。
  _kb: null,          // { active, idx }
  _kbHandler: null,

  initKeyboardCrosshair() {
    if (this._kbHandler) return;
    this._kb = { active: false, idx: -1 };
    // capture 阶段拦截：Esc 不能让 app.js 的「导航回退/收起面板」同时触发
    document.addEventListener('keydown', this._kbHandler = (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (this.mode === 'trends') { this.onTrendsKey(e); return; }   // 分时图键盘十字光标
      if (this.mode !== 'kline' || !this.chart) return;
      if (e.key === 'Escape') {
        if (this._kb && this._kb.active) {
          this.hideKbCrosshair();
          e.preventDefault(); e.stopPropagation();
        }
        return;
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const n = this.kbDataList().length;
      if (!n) return;
      e.preventDefault(); e.stopPropagation();
      // 未激活（或数据换股后越界）：落在最新一根K线上
      if (!this._kb.active || this._kb.idx < 0 || this._kb.idx >= n) { this.showKbCrosshair(n - 1); return; }
      const idx = this._kb.idx + (e.key === 'ArrowLeft' ? -1 : 1);
      if (idx >= n) { this.hideKbCrosshair(); return; }   // 越过最新K线 → 关闭
      this.showKbCrosshair(Math.max(0, idx));
    }, true);
    const stage = document.getElementById('chart-stage');
    if (stage) stage.addEventListener('mousemove', () => {
      if (this._kb && this._kb.active) this.hideKbCrosshair();
    });
  },

  // ===== 分时图键盘十字光标（与日K同手感）=====
  // ← 激活（落在最新分钟点）并逐点左移；→ 右移，越过最新点即关闭；Esc 关闭；
  // 鼠标在分时图上一动即退出键盘模式（鼠标十字光标接管）。
  // 复用 _tvPin 钉住渲染链路（完整十字 + 价格/涨跌幅/时间标签 + 数值浮层）。
  _tvKb: { active: false, idx: -1 },

  onTrendsKey(e) {
    if (e.key === 'Escape') {
      if (this._tvKb.active) {
        this.hideTrendsKb();
        e.preventDefault(); e.stopPropagation();   // 不让 ESC 同时触发「返回K线/导航回退」
      }
      return;   // 未激活时放行：历史分时 ESC 返回K线等原有链路
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const d = this.trendsData;
    if (!d || !d.list || !d.list.length) return;
    const n = d.list.length;
    e.preventDefault(); e.stopPropagation();
    // 未激活（或换股后越界）：落在最新分钟点上
    if (!this._tvKb.active || this._tvKb.idx < 0 || this._tvKb.idx >= n) { this.showTrendsKb(n - 1); return; }
    const idx = this._tvKb.idx + (e.key === 'ArrowLeft' ? -1 : 1);
    if (idx >= n) { this.hideTrendsKb(); return; }   // 越过最新分钟 → 关闭
    this.showTrendsKb(Math.max(0, idx));
  },

  showTrendsKb(idx) {
    const d = this.trendsData;
    const wrap = document.getElementById('trends-wrap');
    if (!d || !wrap) return;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    const padL = 56, plotW = W - 56 - 56;
    const t = d.list[idx];
    if (!t) return;
    const rel = t.rel != null ? t.rel : idx;   // 距开盘分钟（1 个点 = 1 分钟）
    const start = d.auction ? -15 : 0;
    const mx = padL + (rel - start) / (240 - start) * plotW;
    // 横线 y 沿用上次位置（含鼠标点选的钉住位置），无历史时落在价格区中部
    const padT = 10, priceH = (H - padT) * 0.72;
    const my = (this._tvPin && this._tvPin.my) || (padT + priceH * 0.45);
    this._tvPin = { mx, my, kb: true };   // kb 标记：键盘光标所有，退出时清除
    this._tvKb.active = true;
    this._tvKb.idx = idx;
    this.drawTrends();
  },

  hideTrendsKb() {
    this._tvKb.active = false;
    if (this._tvPin && this._tvPin.kb) this._tvPin = null;   // 只清键盘设置的钉住，鼠标点选保留
    if (this.trendsData) this.drawTrends();
  },

  kbDataList() { return this.chart.getChartStore().getDataList(); },

  showKbCrosshair(idx) {
    const cs = this.chart.getChartStore(), ts = cs.getTimeScaleStore();
    const bs = ts.getBarSpace();
    // 出视区时把十字光标所在K线精确平移到左/右边缘（通达信手感：每按一次只拖出一根）。
    // 不能用 scrollToDataIndex——它把目标推到右边缘，会整屏跳滚；
    // 也不能用 getVisibleRange().from/to 判断出界——它带右侧留白钳位且滞后于像素位置，
    // 会导致滚动量先被右侧留白吸收、随后连跳多根。
    // 改为纯像素判定：x(i) = W - (n + diff - i - 0.5) * bar，正距离=内容右移。
    const n = cs.getDataList().length;
    const diff = ts.getLastBarRightSideDiffBarCount();
    const x0 = ts.dataIndexToCoordinate(idx);
    const rightSlotX = ts.dataIndexToCoordinate(n + diff - 1);   // 右缘槽位中心 = 视宽 - halfBar
    let shift = 0;
    if (x0 < bs.halfBar) shift = bs.halfBar - x0;                // 左出界：内容右移补距
    else if (x0 > rightSlotX) shift = rightSlotX - x0;           // 右出界：内容左移（负值）
    if (shift) this.chart.scrollByDistance(shift, false);
    const x = ts.dataIndexToCoordinate(idx);                     // 滚动后重取坐标
    // 横线 y 沿用上次位置（无鼠标历史时默认落在主图上部）
    const prev = cs.getTooltipStore().getCrosshair();
    cs.getTooltipStore().setCrosshair({ x, y: (prev && prev.y) || 90, paneId: 'candle_pane' });
    this._kb.active = true; this._kb.idx = idx;
    this.renderKbBox(idx, x);
  },

  hideKbCrosshair() {
    if (this._kb) this._kb.active = false;
    try { if (this.chart) this.chart.getChartStore().getTooltipStore().setCrosshair(); } catch (e) {}
    const b = document.getElementById('kb-crosshair-box');
    if (b) b.remove();
  },

  renderKbBox(idx, x) {
    const list = this.kbDataList(), k = list[idx], prev = list[idx - 1];
    if (!k) return;
    let b = document.getElementById('kb-crosshair-box');
    if (!b) {
      b = document.createElement('div');
      b.id = 'kb-crosshair-box';
      document.getElementById('chart-stage').appendChild(b);
    }
    const d = new Date(k.timestamp), p = v => String(v).padStart(2, '0');
    const isDay = d.getHours() === 0 && d.getMinutes() === 0;
    const timeStr = isDay
      ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
      : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    const pc = prev ? prev.close : null;   // 前收，作红绿基准
    const cls = v => pc == null || v === pc ? 'kb-flat' : v > pc ? 'kb-up' : 'kb-down';
    const fix = v => (v == null || isNaN(v)) ? '--' : (+v).toFixed(2);
    const span = (v, suffix) => v == null
      ? '<span class="kb-flat">--</span>'
      : `<span class="${v > 0 ? 'kb-up' : v < 0 ? 'kb-down' : 'kb-flat'}">${v > 0 ? '+' : ''}${fix(v)}${suffix || ''}</span>`;
    const row = (label, val) => `<span>${label}</span><b>${val}</b>`;
    const chg = pc == null ? null : k.close - pc;
    const pct = pc ? (k.close - pc) / pc * 100 : null;
    const amp = pc ? (k.high - k.low) / pc * 100 : null;
    const vol = (k.volume && typeof fmtVol === 'function') ? fmtVol(k.volume) : '--';
    const amt = (k.amount && typeof fmtAmount === 'function') ? fmtAmount(k.amount) : '--';
    b.innerHTML =
      `<span class="kb-time">${timeStr}</span>` +
      row('开盘', `<span class="${cls(k.open)}">${fix(k.open)}</span>`) +
      row('最高', `<span class="${cls(k.high)}">${fix(k.high)}</span>`) +
      row('最低', `<span class="${cls(k.low)}">${fix(k.low)}</span>`) +
      row('收盘', `<span class="${cls(k.close)}">${fix(k.close)}</span>`) +
      row('涨跌', span(chg)) +
      row('涨幅', span(pct, '%')) +
      row('振幅', amp == null ? '<span class="kb-flat">--</span>' : fix(amp) + '%') +
      row('成交量', vol) +
      row('成交额', amt);
    // 贴着十字光标放，靠右时翻到左侧
    const stage = document.getElementById('chart-stage');
    const w = b.offsetWidth || 150;
    let left = x + 14;
    if (left + w > stage.clientWidth - 8) left = x - w - 14;
    b.style.left = Math.max(4, Math.round(left)) + 'px';
    b.style.top = '6px';
  },

  // 构造一个指标的创建/覆盖配置：带上该指标已保存的参数与线条颜色
  indicatorOption(name) {
    if (!this.indicatorParams) this.loadIndicatorParams();
    const arr = (this.indicatorParams[name] || []).slice();
    const o = { name, calcParams: arr };
    const st = this.colorStylesFor(name, arr.length);
    if (st) o.styles = st;
    return o;
  },

  // 每个窗格顶部都由参数行占据。图表库自带的图例会压在参数行下沿、
  // 甚至叠到 K 线上露出半行小字，故统一用空图例数据源隐藏；
  // 主图还额外有一行开高低收图例（shouldOhlc），一并关掉。
  hideAllLegends() {
    if (!this.chart) return;
    this.activeNames().forEach(n => {
      try {
        const o = {
          name: n,
          createTooltipDataSource: () => ({ name: '', calcParamsText: '', values: [], icons: [] })
        };
        if (IND_TEMPLATES[n] && IND_TEMPLATES[n].kind === 'main') o.shouldOhlc = false;
        this.chart.overrideIndicator(o, this.paneIdOf(n));
      } catch (e) {}
    });
  },

  // ===== 应用「主图 + 1~3 副图」配置 =====
  // 按索引对齐新旧配置：同位换指标时先把新指标堆到同一窗格再移除旧指标，
  // 窗格 id / 顺序 / 拖拽高度都不变；多余窗格移除，缺少的追加到末尾。
  // 全程不重建整张图，K 线数据、画线、缩放状态都保持。
  applySubPaneConfig(next) {
    const cfg = this.validateConfig(next);
    if (!cfg) return { ok: false, msg: '配置无效：需 1 个主图指标与 1~3 个不重复的副图指标' };
    if (!this.chart) { this.config = cfg; this.saveConfig(); return { ok: true }; }
    const old = this.config;
    const oldPane = Object.assign({}, this.paneIds);
    const c = this.chart;
    const ph = this.paneHeight();
    const subOpt = h => ({ height: h, dragEnabled: true, minHeight: 20 });
    const ids = {};

    // 1) 主图换指标（candle_pane 是固定窗格，移除指标不会删掉它）
    if (old.main !== cfg.main) {
      c.createIndicator(this.indicatorOption(cfg.main), false,
        { id: 'candle_pane', dragEnabled: true, minHeight: 56 });
      c.removeIndicator('candle_pane', old.main);
    }
    ids[cfg.main] = 'candle_pane';

    // 2) 逐位对齐副图
    const n = Math.min(old.subs.length, cfg.subs.length);
    for (let i = 0; i < n; i++) {
      const a = old.subs[i], b = cfg.subs[i], pid = oldPane[a];
      if (a === b) { ids[b] = pid || c.createIndicator(this.indicatorOption(b), false, subOpt(ph)); continue; }
      if (pid) {
        c.createIndicator(this.indicatorOption(b), false,
          Object.assign({ id: pid }, subOpt(ph)));
        c.removeIndicator(pid, a);
        ids[b] = pid;
      } else {
        ids[b] = c.createIndicator(this.indicatorOption(b), false, subOpt(ph));
      }
    }
    // 3) 多余的副图：移除最后一个指标后库会自动删除该窗格
    for (let i = n; i < old.subs.length; i++) {
      const a = old.subs[i];
      if (oldPane[a]) c.removeIndicator(oldPane[a], a);
    }
    // 4) 新增的副图追加到末尾
    for (let i = n; i < cfg.subs.length; i++) {
      const b = cfg.subs[i];
      ids[b] = c.createIndicator(this.indicatorOption(b), false, subOpt(ph));
    }

    this.config = cfg;
    this.paneIds = ids;
    this.hideAllLegends();
    this.userDragged = false;
    this.saveConfig();
    this.resetPaneHeights();          // 按新副图数量重新分配高度并 resize
    try {
      if (typeof IndParams !== 'undefined') { IndParams.rebuildRows(); IndParams.render(); }
    } catch (e) {}
    this.syncParamRows();
    return { ok: true };
  },


  // 外部（#zone-split 分区拖拽条）改变图表容器高度后的即时响应：
  // 立即重排各窗格、修正溢出、把参数行贴合到新位置；
  // 不重置用户手动拖好的窗格高度，最终自适应仍由 initLayoutWatch 完成。
  stageResized() {
    if (!this.chart) return;
    try {
      const el = document.getElementById('chart-container');
      const h = el && el.clientHeight;
      const ps = this.drawPanes();
      // 分区拖动后：副图保持当前高度（含用户手动拖出的比例），
      // 主图自动吃掉「容器 - x轴 - 分隔条 - 各副图」的全部剩余空间 → 区域自动调节。
      if (h && ps.length > 1 && this.mode === 'kline') {
        const subs = ps.slice(1);
        const sum = subs.reduce((a, p) => a + p.getBounding().height, 0);
        const mainH = Math.max(56, Math.round(h - 24 - 8 * subs.length - sum));
        this.chart.setPaneOptions({ id: 'candle_pane', height: mainH });
      }
      this.chart.resize();
    } catch (e) {}
    try { this.fitPanesIfOverflow(); } catch (e) {}
    if (this.mode === 'trends') { try { this.drawTrends(); } catch (e) {} }
    this.syncParamRows();
  },

  // 指标参数行已分布到各窗格顶部：布局/模式变化后通知 app.js 重新定位
  syncParamRows() {
    try {
      if (typeof IndParams !== 'undefined' && IndParams.syncPositions) IndParams.syncPositions();
    } catch (e) {}
  },
  syncQuote() {
    try {
      if (typeof IndParams !== 'undefined' && IndParams.updateQuote) IndParams.updateQuote(this.lastKline);
    } catch (e) {}
  },

  // 周期按钮高亮统一由「当前模式」驱动：
  // 双击指数/个股、周期按钮、键盘精灵等所有入口都必须一致，避免进了分时图却仍高亮日K
  syncPeriodTabs() {
    document.querySelectorAll('#period-tabs button').forEach(b => {
      const on = this.mode === 'trends'
        ? b.dataset.mode === 'trends' && !this.minlineDate    // 历史某日分时：不点亮任何周期按钮
        : b.dataset.klt === String(this.klt);
      b.classList.toggle('active', !!on);
    });
  },

  showMode(mode, klt) {
    if (mode !== this.mode || (klt && klt !== this.klt)) this._dataRequest = (this._dataRequest || 0) + 1;
    this.mode = mode;
    // 离开分时图：清掉分时键盘十字光标与钉住
    if (mode !== 'trends' && this._tvKb && this._tvKb.active) {
      this._tvKb.active = false;
      if (this._tvPin && this._tvPin.kb) this._tvPin = null;
    }
    // 换周期：K 线序列时间轴完全不同，画线先存档再清除，待新周期 K 线载入后按时间戳重新落位
    if (mode === 'kline' && klt && this.klt && klt !== this.klt) {
      this.saveDrawings(this._drawSecid);
      this.removeAllOverlays();
      this._drawNeedsRestore = true;
    }
    if (klt) this.klt = klt;
    document.getElementById('chart-container').style.display = mode === 'kline' ? 'block' : 'none';
    document.getElementById('trends-wrap').style.display = mode === 'trends' ? 'block' : 'none';
    // 切到分时图时收起「点值」编辑器，避免浮层留在分时页面上
    if (mode === 'trends') {
      const p = document.getElementById('draw-point-editor');
      if (p) p.classList.add('hidden');
    }
    if (mode === 'trends') this.hideChartMsg();
    else if (this.chart) setTimeout(() => { this.chart.resize(); this.syncParamRows(); }, 0);
    this.syncParamRows();
    this.syncPeriodTabs();
  },

  async load(secid, name) {
    this.secid = secid;
    this.symbolName = name || '';
    // 画线按个股存档：换股时保存旧股画线 → 从图上移除 → 待新股 K 线载入后恢复新股画线，
    // 避免在 A 股上画的线串到 B 股的图上
    if (this._drawSecid !== secid) {
      this.saveDrawings(this._drawSecid);
      this.removeAllOverlays();
      this._drawSecid = secid;
      this._drawNeedsRestore = true;
    }
    if (this.mode === 'trends') return this.loadTrends();
    return this.loadKline();
  },

  // ===== 画线按个股保存/恢复 =====
  // klinecharts 10 的 OverlayStore.getInstances() 返回当前图上全部画线实例。
  drawingsKey: 'tdx_drawings_map',
  _drawSecid: null,
  _drawNeedsRestore: false,

  readDrawMap() {
    try {
      const m = JSON.parse(localStorage.getItem(this.drawingsKey)) || {};
      // 兼容旧版扁平数组格式 → 迁移为按类型分组 { segment:[...], priceLine:[...] }
      Object.keys(m).forEach(k => {
        if (Array.isArray(m[k])) {
          const g = {};
          m[k].forEach(o => { if (o && o.name) (g[o.name] = g[o.name] || []).push(o); });
          m[k] = g;
        }
      });
      return m;
    } catch (e) { return {}; }
  },
  writeDrawMap(m) {
    try { localStorage.setItem(this.drawingsKey, JSON.stringify(m)); } catch (e) {}
  },

  // 当前图上全部画线实例（klinecharts 10：getOverlayStore 挂在 ChartStore 上）
  overlayInstances() {
    if (!this.chart) return [];
    try {
      const store = this.chart.getOverlayStore
        ? this.chart.getOverlayStore()
        : this.chart.getChartStore().getOverlayStore();
      return store.getInstances() || [];
    } catch (e) { return []; }
  },

  // 当前图上全部「已画完」的画线序列化为纯数据（正在绘制的跳过）
  serializeOverlays() {
    const insts = this.overlayInstances();
    const out = [];
    insts.forEach(inst => {
      try {
        if (typeof inst.isDrawing === 'function' && inst.isDrawing()) return;
        const pts = (inst.points || []).map(p => ({
          timestamp: p.timestamp, dataIndex: p.dataIndex, value: +p.value
        })).filter(p => Number.isFinite(p.value));
        if (!pts.length) return;
        const o = { name: inst.name || (inst.getName && inst.getName()), points: pts };
        if (inst.paneId && inst.paneId !== 'candle_pane') o.paneId = inst.paneId;
        if (inst.lock) o.lock = true;
        if (inst.styles) {
          try { o.styles = JSON.parse(JSON.stringify(inst.styles)); } catch (e) {}
        }
        out.push(o);
      } catch (e) {}
    });
    return out;
  },

  // 把当前图上的画线写进该股存档（按画线类型分组；无画线时清除该股存档）
  saveDrawings(secid) {
    if (!secid || !this.chart) return;
    const g = {};
    this.serializeOverlays().forEach(o => { (g[o.name] = g[o.name] || []).push(o); });
    const m = this.readDrawMap();
    if (Object.keys(g).length) m[secid] = g; else delete m[secid];
    this.writeDrawMap(m);
  },

  // forgetDrawings(secid, type)：删除该股存档；type 缺省删全部类型，指定则只删该类型
  forgetDrawings(secid, type) {
    if (!secid) return;
    const m = this.readDrawMap();
    if (!m[secid]) return;
    if (!type) delete m[secid];
    else {
      if (type === 'all') Object.keys(m[secid]).forEach(k => { delete m[secid][k]; });
      else delete m[secid][type];
      if (!Object.keys(m[secid]).length) delete m[secid];
    }
    this.writeDrawMap(m);
  },

  removeAllOverlays() {
    if (!this.chart) return;
    try { this.chart.removeOverlay(); } catch (e) {}
  },

  // 清除指定类型的画线：先按类型从图上移除，再同步删除该类型的存档。
  // 该类型画线挂的精确值黄底标签（preciseTag）锚点与母线重合，一并清除避免残留
  clearOverlaysByType(type) {
    const insts = this.overlayInstances();
    const targets = insts.filter(i => (i.name || (i.getName && i.getName())) === type);
    // 记录母线锚点（时间戳+价格），用于匹配清除其 preciseTag
    const anchors = [];
    targets.forEach(i => (i.points || []).forEach(p => {
      if (Number.isFinite(+p.value)) anchors.push({ ts: p.timestamp, v: +p.value });
    }));
    targets.forEach(i => { try { this.chart.removeOverlay(i.id); } catch (e) {} });
    insts.filter(i => (i.name || (i.getName && i.getName())) === 'preciseTag').forEach(tag => {
      const p = (tag.points || [])[0];
      if (!p || !Number.isFinite(+p.value)) return;
      const hit = anchors.some(a => a.ts === p.timestamp && Math.abs(a.v - +p.value) < 1e-6);
      if (hit) { try { this.chart.removeOverlay(tag.id); } catch (e) {} }
    });
    // 存档同步：删除该类型，并清掉其中锚点已被移除的 preciseTag
    const m = this.readDrawMap();
    const g = m[this.secid];
    if (g && g.preciseTag) {
      g.preciseTag = g.preciseTag.filter(o => {
        const p = (o.points || [])[0];
        if (!p || !Number.isFinite(+p.value)) return true;
        return !anchors.some(a => a.ts === p.timestamp && Math.abs(a.v - +p.value) < 1e-6);
      });
      if (!g.preciseTag.length) delete g.preciseTag;
      if (!Object.keys(g).length) delete m[this.secid];
      this.writeDrawMap(m);
    }
    this.forgetDrawings(this.secid, type);
  },

  // ===== 右键删除单条画线 =====
  // 库默认行为：右键直接点中线条会「静默删除实例」且不同步存档（切股后线条复活）。
  // 给每条画线挂 onRightClick 回调：返回 true 阻止默认删除，同时记录被右键的实例 id，
  // 由 app.js 的右键菜单展示「删除该线条」按钮，走 deleteOverlayById 同步存档。
  rcEvents() {
    return {
      onRightClick: ({ overlay }) => {
        if (overlay && overlay.id) this._rcOverlayId = overlay.id;
        return true;   // 阻止库默认的静默删除
      }
    };
  },
  clearRcTarget() { this._rcOverlayId = null; },

  // 命中检测：右键坐标是否落在某条「已画完」的画线上（锚点 9px / 线体 7px 容差）。
  // priceLine 按水平线 y 判定；fibonacciLine 按斜线段 + 各水平回撤位判定；其余按线段距离。
  overlayHitTest(clientX, clientY) {
    if (!this.chart || this.mode !== 'kline') return null;
    const el = document.getElementById('chart-container');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    const insts = this.overlayInstances()
      .filter(i => !(typeof i.isDrawing === 'function' && i.isDrawing()));
    const nameOf = i => i.name || (i.getName && i.getName());
    const toPix = (inst, p) => {
      try {
        const pt = { value: +p.value };
        if (Number.isFinite(p.dataIndex)) pt.dataIndex = p.dataIndex;
        else if (p.timestamp != null) pt.timestamp = p.timestamp;
        // absolute: true → y 含窗格顶部偏移，坐标相对 chart-container
        const r = this.chart.convertToPixel([pt], { paneId: inst.paneId || 'candle_pane', absolute: true });
        if (r && r[0] && Number.isFinite(r[0].x) && Number.isFinite(r[0].y)) return r[0];
      } catch (e) {}
      return null;
    };
    const distSeg = (x, y, x1, y1, x2, y2) => {
      const dx = x2 - x1, dy = y2 - y1;
      const L2 = dx * dx + dy * dy;
      let t = L2 ? ((x - x1) * dx + (y - y1) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
    };
    const TOL = 7;
    for (const inst of insts) {
      const name = nameOf(inst);
      const pix = (inst.points || []).map(p => toPix(inst, p));
      // 锚点附近一律命中
      for (const q of pix) {
        if (q && Math.hypot(px - q.x, py - q.y) <= TOL + 2) return inst;
      }
      if (pix.length >= 2 && pix[0] && pix[1]) {
        const [a, b] = pix;
        if (name === 'priceLine') {
          if (Math.abs(py - a.y) <= TOL) return inst;
        } else if (name === 'fibonacciLine') {
          if (distSeg(px, py, a.x, a.y, b.x, b.y) <= TOL) return inst;
          const xLo = Math.min(a.x, b.x), xHi = Math.max(a.x, b.x);
          if (px >= xLo - 4 && px <= xHi + 4) {
            for (const lv of [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
              if (Math.abs(py - (a.y + (b.y - a.y) * lv)) <= TOL) return inst;
            }
          }
        } else if (name !== 'preciseTag') {
          if (distSeg(px, py, a.x, a.y, b.x, b.y) <= TOL) return inst;
        }
      }
    }
    return null;
  },

  // 按 id 删除单条画线：母线删除时挂在其锚点上的 preciseTag 一并删，随后整体重写存档
  deleteOverlayById(id) {
    if (!this.chart || !id) return null;
    const insts = this.overlayInstances();
    const nameOf = i => i.name || (i.getName && i.getName());
    const target = insts.find(i => i.id === id);
    if (!target) return null;
    const tname = nameOf(target);
    // 非标签母线：记录全部锚点，用于带走挂靠的精确值标签
    const anchors = tname === 'preciseTag' ? [] :
      (target.points || []).filter(p => Number.isFinite(+p.value))
        .map(p => ({ ts: p.timestamp, v: +p.value }));
    try { this.chart.removeOverlay(id); } catch (e) { return null; }
    if (anchors.length) {
      insts.filter(i => nameOf(i) === 'preciseTag').forEach(tag => {
        const p = (tag.points || [])[0];
        if (!p || !Number.isFinite(+p.value)) return;
        if (anchors.some(a => a.ts === p.timestamp && Math.abs(a.v - +p.value) < 1e-6)) {
          try { this.chart.removeOverlay(tag.id); } catch (e) {}
        }
      });
    }
    this.saveDrawings(this.secid);
    return tname;
  },

  // 按存档恢复某股画线（存档按类型分组）：锚点优先按时间戳在当前 K 线序列里找最近一根重新落位
  restoreDrawings(secid) {
    if (!this.chart || !secid) return;
    const g = this.readDrawMap()[secid] || {};
    const data = [];
    try { data = this.chart.getDataList() || []; } catch (e) {}
    Object.keys(g).forEach(type => {
      (g[type] || []).forEach(o => {
        try {
          if (!o || !o.name || !o.points || !o.points.length) return;
          const points = o.points.map(p => {
            const pt = { value: p.value };
            let idx = -1;
            if (p.timestamp != null && data.length) {
              let lo = 0, hi = data.length - 1;
              while (lo < hi) { const mid = (lo + hi) >> 1; if (data[mid].timestamp < p.timestamp) lo = mid + 1; else hi = mid; }
              idx = lo;
              if (idx > 0 && Math.abs((data[idx - 1].timestamp || 0) - p.timestamp) <
                  Math.abs((data[idx].timestamp || 0) - p.timestamp)) idx--;
            }
            if (idx >= 0) {
              pt.dataIndex = idx;
              if (data[idx]) pt.timestamp = data[idx].timestamp;
            } else if (Number.isFinite(p.dataIndex)) pt.dataIndex = p.dataIndex;
            return pt;
          });
          const opt = { name: o.name, points, ...this.rcEvents() };
          if (o.lock) opt.lock = true;
          if (o.styles) opt.styles = o.styles;
          try { this.chart.createOverlay(opt, o.paneId); }
          catch (e) { try { this.chart.createOverlay(opt); } catch (e2) {} }
        } catch (e) {}
      });
    });
  },

  // 拉取失败/为空时自动重试一次（上游偶发瞬断）
  async fetchWithRetry(fetcher, delay = 1500) {
    let j = await fetcher();
    if (!j || j.code !== 0 || !j.list || (!j.list.length && !j.preOpen)) {
      await new Promise(r => setTimeout(r, delay));
      j = await fetcher();
    }
    return j;
  },

  async loadKline() {
    if (!this.chart) return null;
    const request = this._dataRequest = (this._dataRequest || 0) + 1;
    if (this.klineRetryTimer) {
      clearTimeout(this.klineRetryTimer);
      this.klineRetryTimer = null;
    }
    this.bindChartDblclick();     // 双击某根 K 线 → 进该日分时
    this.hideKbCrosshair();       // 换股/换周期后旧光标位置失效，直接关掉
    const sid = this.secid;
    const period = this.klt;
    this.showChartMsg('K 线数据加载中…');
    const j = await this.fetchWithRetry(() => request === this._dataRequest ? API.kline(sid, period) : null);
    if (request !== this._dataRequest || sid !== this.secid || this.mode !== 'kline') return null;
    if (j?.code === 0 && j.list.length) {
      if (sid === this.secid) {
        this.chart.applyNewData(j.list);
        // 换股后的 K 线就绪：恢复该股的画线存档
        if (this._drawNeedsRestore) {
          this._drawNeedsRestore = false;
          this.restoreDrawings(this.secid);
        }
        this.lastKline = j.list;
        this.syncQuote();   // 主图参数行右侧的最新开高低收摘要
      }
      this.hideChartMsg();
      return j;
    }
    this.showChartMsg('K 线数据获取失败，10 秒后自动重试');
    // 两源都失败：10 秒后针对当前股票自动重试，直至成功
    if (!this.klineRetryTimer) {
      this.klineRetryTimer = setTimeout(() => {
        this.klineRetryTimer = null;
        if (this._dataRequest === request && this.secid === sid && this.mode === 'kline' && App.view === 'analysis') this.loadKline();
      }, 10000);
    }
    return j;
  },

  showChartMsg(text) {
    const m = document.getElementById('chart-msg');
    if (m) { m.textContent = text; m.classList.remove('hidden'); }
  },
  hideChartMsg() {
    const m = document.getElementById('chart-msg');
    if (m) m.classList.add('hidden');
  },

  // ===== 分时图（自绘）=====
  trendsData: null,
  // 竞价点仅使用带有当日日期的盘前报价，历史分时只显示连续交易段。
  trendsRel(t, idx, isMin) {
    const m = /(\d{1,2}):(\d{2})/.exec(String((t && t.time) || ''));   // 首个 HH:MM（"2026-01-01 09:30:00" 或 "09:31"）
    let day = null;
    if (m) day = +m[1] * 60 + +m[2];
    else if (isMin && t && t.mins != null) day = t.mins;               // 兜底：历史数据的当日绝对分钟
    if (day == null) return Math.min(idx, 240);                        // 时间不可解析：按索引近似
    if (!isMin && day >= 555 && day <= 565 && t.time.startsWith(Trade.todayStr() + ' ')) return day - 570;
    if (day >= 570 && day <= 690) return day - 570;                    // 09:30~11:30 → 0~120
    if (day >= 780 && day <= 900) return day - 660;                    // 13:00~15:00 → 120~240
    return null;
  },

  // 给每个分时点打上 rel（距开盘分钟）并剔除非交易时段点，保证「1 个点 = 1 分钟」的坐标映射
  normalizeTrends(d) {
    if (!d || !d.list || !d.list.length) return d;
    const isMin = !!d.date;
    const out = [];
    d.list.forEach((t, i) => {
      const rel = this.trendsRel(t, i, isMin);
      if (rel === null || !Number.isFinite(t.price) || t.price <= 0) return;
      out.push({ ...t, rel, avg: t.avg > 0 ? t.avg : t.price });
    });
    return { ...d, list: out, auction: out.some(point => point.rel < 0) };
  },

  async loadTrends() {
    const secid = this.secid;
    const request = this._dataRequest = (this._dataRequest || 0) + 1;
    this.minlineDate = null;                  // 实时分时
    this.hideKbCrosshair();                   // 分时不是 klinecharts 数据，清掉键盘十字光标
    // 换股才清点选/悬停；同股定时刷新（10s 轮询）保留，浮层跟随刷新后的新数据
    if (this._trendsSecid !== this.secid) {
      this._tvPin = null; this._tvHover = null;
      if (this._tvKb) { this._tvKb.active = false; this._tvKb.idx = -1; }
      this._trendsSecid = this.secid;
      this.trendsData = null;
      this.drawTrends();
    }
    const bk = document.getElementById('minline-back');
    if (bk) bk.classList.add('hidden');
    const j = await this.fetchWithRetry(() => request === this._dataRequest ? API.trends(secid) : null);
    if (request !== this._dataRequest || secid !== this.secid || this.mode !== 'trends') return;
    if (j?.code !== 0) {
      if (!this.trendsData) this.showChartMsg('分时行情暂不可用');
      return;
    }
    this.hideChartMsg();
    this.trendsData = this.normalizeTrends(j);
    this.drawTrends();
  },

  // ===== 双击日K → 该交易日的分时图 =====
  // 数据：/api/minline（5 分钟线，可回溯到 2020-01，更早无源）；最后一根=当天则切实时分时。
  // 支持两种手势：左键双击、右键双击（450ms 内连按两次右键，期间不弹右键菜单）。
  bindChartDblclick() {
    const el = document.getElementById('chart-container');
    if (!el || el.__dblBound) return;
    el.__dblBound = true;
    // 兜底：缓存十字光标/柱点击命中的索引（convertFromPixel 万一不可用时用）
    try {
      const pick = d => {
        if (!d) return;
        let idx = typeof d.dataIndex === 'number' ? d.dataIndex : -1;
        if (idx < 0 && d.kLineData && this.lastKline) {
          idx = this.lastKline.findIndex(x => x.timestamp === d.kLineData.timestamp);
        }
        if (idx >= 0) this._hoverIdx = idx;
      };
      this.chart.subscribeAction('onCrosshairChange', pick);
      this.chart.subscribeAction('onCandleBarClick', pick);
    } catch (e) { /* 低版本无此事件 */ }

    // 由光标坐标定位所点中的K线索引（convertFromPixel 优先，失败退回光标缓存）
    const idxFromPos = (cx, cy) => {
      const rect = el.getBoundingClientRect();
      let idx = -1;
      try {
        const pt = this.chart.convertFromPixel(
          { x: cx - rect.left, y: cy - rect.top }, { paneId: 'candle_pane' });
        if (pt && typeof pt.dataIndex === 'number') idx = pt.dataIndex;
      } catch (err) { /* 取不到索引时退回光标缓存 */ }
      if (idx < 0) idx = typeof this._hoverIdx === 'number' ? this._hoverIdx : -1;
      return idx;
    };
    const openUnder = (cx, cy) => {
      if (this.mode !== 'kline' || !this.chart) return;
      // 正在画线时双击是「结束画线」，不能抢
      if (document.querySelector('#draw-tools button[data-overlay].active,#draw-point-editor:not(.hidden)')) return;
      const list = this.lastKline;
      if (!list || !list.length) return;
      let idx = idxFromPos(cx, cy);
      // 点在首根左侧/末根右侧的空白区时 convertFromPixel 会给出越界索引，收敛到端点
      if (idx < 0) idx = 0;
      if (idx > list.length - 1) idx = list.length - 1;
      this.openMinline(list[idx].timestamp);
    };

    el.addEventListener('dblclick', e => {
      if (e.target && e.target.closest && e.target.closest(SEP_SEL)) return;  // 分隔条双击=恢复窗格高度
      openUnder(e.clientX, e.clientY);
    });
    let touchStart = null, firstTap = null;
    el.addEventListener('pointerdown', e => {
      if (e.pointerType === 'touch') touchStart = { x: e.clientX, y: e.clientY };
    });
    el.addEventListener('pointercancel', () => { touchStart = firstTap = null; });
    el.addEventListener('pointerup', e => {
      if (e.pointerType !== 'touch' || !touchStart) return;
      const distance = Math.hypot(touchStart.x - e.clientX, touchStart.y - e.clientY);
      touchStart = null;
      if (distance > 12) { firstTap = null; return; }
      const time = performance.now();
      if (firstTap && time - firstTap.time < 350 && Math.hypot(firstTap.x - e.clientX, firstTap.y - e.clientY) < 24) {
        firstTap = null;
        openUnder(e.clientX, e.clientY);
      } else {
        firstTap = { time, x: e.clientX, y: e.clientY };
      }
    });

    // 右键双击某根日K → 该日分时；单击右键仍弹原有菜单。
    // 在 document 捕获阶段统一监听：第一次右键弹出的菜单恰好盖住光标，
    // 第二次右键会落在菜单上而不是 canvas 上，所以必须同时认「点在菜单上」的右键。
    // （窗口取 600ms：略宽于 Windows 默认 500ms 双击时限）
    let lastRightTs = 0, lastRightPos = null;
    document.addEventListener('contextmenu', e => {
      if (this.mode !== 'kline' || !this.chart) return;
      const menu = document.getElementById('chart-menu');
      const inChart = !!(e.target.closest && e.target.closest('#chart-container'));
      const onMenu = !!(menu && !menu.classList.contains('hidden') && menu.contains(e.target));
      if (!inChart && !onMenu) { lastRightPos = null; return; }
      const now = Date.now();
      const isDouble = now - lastRightTs < 600 && !!lastRightPos;
      lastRightTs = now;
      if (!isDouble) {
        // 第一次右键：记住位置，放行给原有菜单逻辑
        if (inChart) lastRightPos = { x: e.clientX, y: e.clientY };
        return;
      }
      e.preventDefault();
      e.stopPropagation();                        // 第二次右键：不再弹菜单，直接进该日分时
      if (menu) menu.classList.add('hidden');
      // 定位优先用本次事件的位置；落在菜单上时退回第一次右键的位置
      const pos = inChart ? { x: e.clientX, y: e.clientY } : (lastRightPos || { x: e.clientX, y: e.clientY });
      lastRightPos = null;
      openUnder(pos.x, pos.y);
    }, true);
  },
  async openMinline(ts) {
    const secid = this.secid;
    const request = this._dataRequest = (this._dataRequest || 0) + 1;
    const menu = document.getElementById('chart-menu');   // 兜底：进分时前确保右键菜单已收起
    if (menu) menu.classList.add('hidden');
    const dt = new Date(ts);
    const ymd = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') +
      '-' + String(dt.getDate()).padStart(2, '0');
    const list = this.lastKline || [];
    const last = list[list.length - 1];
    if (last?.timestamp === ts && ymd === Trade.todayStr()) {
      // 点的是最后一根：直接看当日实时分时（1 分钟粒度）
      this.showMode('trends');
      return this.loadTrends();
    }
    this.showChartMsg(`${ymd} 分时加载中…`);
    let j = null;
    try { j = await API.minline(secid, ymd); } catch (e) { j = null; }
    if (request !== this._dataRequest || secid !== this.secid || this.mode !== 'kline') return;
    if (!j || j.code !== 0 || !j.list || !j.list.length) {
      this.showChartMsg(`${ymd}：${(j && j.msg) || '分时获取失败'}`);
      setTimeout(() => this.hideChartMsg(), 2600);
      return;
    }
    this.hideChartMsg();
    this._tvPin = null; this._tvHover = null;
    this._prevKlt = this.klt;
    this.minlineDate = ymd;
    this.trendsData = this.normalizeTrends({
      date: ymd, preClose: j.preClose, list: j.list,
      open: j.open, high: j.high, low: j.low, close: j.close, vol: j.vol, amt: j.amt
    });
    this.showMode('trends');
    this.drawTrends();
  },
  exitMinline() {
    if (!this.minlineDate) return false;
    this.minlineDate = null;
    this.trendsData = null;
    const bk = document.getElementById('minline-back');
    if (bk) bk.classList.add('hidden');
    this.showMode('kline', this._prevKlt || this.klt);
    return true;
  },
  ensureMinlineBack() {
    let b = document.getElementById('minline-back');
    if (!b) {
      b = document.createElement('button');
      b.id = 'minline-back';
      b.type = 'button';
      b.textContent = '← 返回K线 (ESC)';
      b.title = '返回刚才的 K 线图';
      b.addEventListener('click', () => this.exitMinline());
      const wrap = document.getElementById('trends-wrap');
      if (wrap) wrap.appendChild(b);
    }
    b.classList.remove('hidden');
  },

  // 计算涨跌停价（A股规则：主板±10%，创业板/科创板±20%，北交所±30%，ST±5%）
  limitPrices(code, pre, name) {
    const tick = pre < 1 ? 0.001 : 0.01;
    let ratio = 0.10;
    if (/^(8|4|920)/.test(code)) ratio = 0.30;        // 北交所
    else if (/^68[89]/.test(code)) ratio = 0.20;      // 科创板
    else if (/^30[01]/.test(code)) ratio = 0.20;      // 创业板
    else ratio = 0.10;                                // 主板
    if (name && /^\*?ST/.test(name)) ratio = 0.05;     // ST 股
    const high = Math.round(pre * (1 + ratio) / tick) * tick;
    const low = Math.round(pre * (1 - ratio) / tick) * tick;
    return { high, low, ratio };
  },

  drawTrends() {
    const canvas = document.getElementById('trends-canvas');
    const wrap = document.getElementById('trends-wrap');
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const d = this.trendsData;
    const auctionLabel = document.getElementById('trends-auction');
    if (!d || d.date) auctionLabel.textContent = '';
    else if (d.auction) auctionLabel.textContent = '开盘集合竞价';
    else auctionLabel.textContent = d.preOpen ? '等待开盘，暂无当日竞价数据' : '暂无当日竞价数据';
    if (!d || !d.list.length) return;
    const pre = d.preClose;
    const list = d.list;
    const isMin = !!d.date;          // 历史某日分时（5 分钟一个点，按 mins 定位）

    const padL = 56, padR = 56, padT = 10;
    const priceH = (H - padT) * 0.72, volTop = padT + priceH + 14, volH = H - volTop - 20;
    const plotW = W - padL - padR;

    // 价格区间：上限=当日涨停价，下限=当日跌停价（按板块涨跌停幅度计算）
    const code = (this.secid || '').split('.')[1] || '';
    const lim = this.limitPrices(code, pre, this.symbolName);
    const up = lim.high, dn = lim.low;

    const start = d.auction ? -15 : 0;
    const xt = m => padL + ((Math.min(Math.max(m, start), 240) - start) / (240 - start)) * plotW;
    // 第 i 个点：优先用 rel（距开盘分钟，normalizeTrends 已算好），保证 1 分钟 = 1 刻度
    const x = i => {
      const t = list[i];
      let r = t.rel;
      if (r == null) r = isMin ? (t.mins >= 780 ? t.mins - 660 : t.mins - 570) : i;
      return xt(r);
    };
    const y = p => padT + (up - p) / (up - dn) * priceH;

    // 背景网格
    ctx.clearRect(0, 0, W, H);
    ctx.font = '11px Consolas';
    ctx.strokeStyle = '#1c2331';
    ctx.fillStyle = '#7a8499';
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const p = up - (up - dn) * i / 4;
      const yy = y(p);
      // 涨停/跌停线加粗高亮
      const isHigh = i === 0, isLow = i === 4;
      ctx.lineWidth = isHigh || isLow ? 1.4 : 1;
      ctx.strokeStyle = isHigh ? 'rgba(239,68,68,.55)' : isLow ? 'rgba(34,197,94,.55)' : '#1c2331';
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
      ctx.lineWidth = 1;
      const pctV = (p - pre) / pre * 100;
      ctx.fillStyle = '#cfd6e4'; ctx.fillText(p.toFixed(2), 4, yy + 4);
      ctx.fillStyle = pctV > 0 ? '#ef4444' : pctV < 0 ? '#22c55e' : '#7a8499';
      ctx.textAlign = 'right';
      let pctLabel = (pctV > 0 ? '+' : '') + pctV.toFixed(2) + '%';
      if (isHigh) pctLabel += ' 涨停';
      if (isLow) pctLabel += ' 跌停';
      ctx.fillText(pctLabel, W - 4, yy + 4);
      ctx.textAlign = 'left';
    }
    // 时间轴（A股交易时段 9:30-11:30 / 13:00-15:00，午休压缩：i=120 即 13:00）
    const timeAt = i => {
      const mins = i >= 120 ? i + 90 : i; // 下午段：13:00=570+210 分钟 → mins=i+90（i=120→13:00，i=240→15:00）
      const h = 9 * 60 + 30 + mins;
      return String(Math.floor(h / 60)).padStart(2, '0') + ':' + String(h % 60).padStart(2, '0');
    };
    ctx.fillStyle = '#7a8499'; ctx.textAlign = 'center';
    if (d.auction) {
      ctx.fillStyle = 'rgba(128, 172, 255, .08)';
      ctx.fillRect(xt(-15), padT, xt(0) - xt(-15), volTop + volH - padT);
      ctx.fillStyle = '#7a8499';
      ctx.fillText('09:15', xt(-15), H - 6);
    }
    [0, 60, 120, 180, 240].forEach(m => {
      const label = m === 120 ? '11:30/13:00' : timeAt(m);   // 午休分界：上午收盘/下午开盘并排显示
      ctx.fillText(label, Math.min(Math.max(xt(m), 20), W - 20), H - 6);
    });

    // 最大成交量为分时量柱基准
    const maxVol = Math.max(1, ...list.map(t => Number(t.volume) || 0));

    // 价格线：涨跌幅为正（点价 > 昨收）的段红色，为负的段绿色；
    // 跨越昨收的线段按线性插值切分成两段，颜色分界精确落在昨收虚线上
    const UP = '#ef4444', DN = '#22c55e';
    ctx.lineWidth = 1.2;
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      if (a.rel < 0 && b.rel >= 0) continue;
      const x0 = x(i - 1), x1 = x(i), y0 = y(a.price), y1 = y(b.price);
      const d0 = a.price - pre, d1 = b.price - pre;
      if (d0 * d1 < 0) {                                  // 穿越昨收：求交点后各画半段
        const t = d0 / (d0 - d1);
        const xc = x0 + (x1 - x0) * t, yc = y0 + (y1 - y0) * t;
        ctx.strokeStyle = d0 > 0 ? UP : DN;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(xc, yc); ctx.stroke();
        ctx.strokeStyle = d1 > 0 ? UP : DN;
        ctx.beginPath(); ctx.moveTo(xc, yc); ctx.lineTo(x1, y1); ctx.stroke();
      } else {                                            // 同侧（含恰好等于昨收）：整段单色
        ctx.strokeStyle = (d0 + d1) >= 0 ? UP : DN;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
    }
    // 均价线（黄）
    ctx.strokeStyle = '#eab308'; ctx.beginPath();
    list.forEach((t, i) => i === 0 ? ctx.moveTo(x(i), y(t.avg)) : ctx.lineTo(x(i), y(t.avg)));
    ctx.stroke();
    // 昨收虚线
    ctx.strokeStyle = '#4b5563'; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(padL, y(pre)); ctx.lineTo(W - padR, y(pre)); ctx.stroke();
    ctx.setLineDash([]);

    // 成交量柱（历史分时每个点覆盖 5 分钟，柱子按点数等分加粗）
    const bw = isMin ? Math.max(2, plotW / 48 * 0.55) : 2;
    list.forEach((t, i) => {
      const h = t.volume / maxVol * volH;
      ctx.fillStyle = t.price >= (i > 0 ? list[i - 1].price : pre) ? '#ef4444' : '#22c55e';
      ctx.fillRect(x(i) - bw / 2, padT + priceH + 14 + volH - h, bw, h);
    });

    // 成交量近似刻度（右侧）：最大量、半量、0
    {
      const vy0 = padT + priceH + 14;
      ctx.strokeStyle = '#1c2331'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, vy0 + volH / 2); ctx.lineTo(W - padR, vy0 + volH / 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#7a8499'; ctx.textAlign = 'right'; ctx.font = '10px Consolas';
      ctx.fillText(fmtVol(maxVol), W - 4, vy0 + 8);
      ctx.fillText(fmtVol(maxVol / 2), W - 4, vy0 + volH / 2 + 3);
      ctx.fillText('0', W - 4, vy0 + volH - 1);
      ctx.font = '11px Consolas';
    }

    // 图例
    const lastP = list[list.length - 1];
    // 统一解析时间字符串中的 HH:MM：实时分时是 "2026-01-01 09:30:00"（带日期秒），
    // 历史分时是 "09:31"；slice(-5) 会截到秒尾（如 "00:00"）导致时间显示错误
    const timeHM = s => {
      const m = /(\d{1,2}:\d{2})(?::\d{2})?$/.exec(String(s || ''));
      return m ? (m[1].length === 4 ? '0' + m[1] : m[1]) : '';
    };
    const pctv = pre ? (lastP.price - pre) / pre * 100 : 0;
    ctx.fillStyle = '#cfd6e4'; ctx.textAlign = 'left';
    const head = isMin ? `${this.symbolName || ''}  ${d.date} 分时` : `${this.symbolName || ''}  分时`;
    const tail = isMin
      ? `    收 ${lastP.price.toFixed(2)}    均价 ${lastP.avg.toFixed(2)}    昨收 ${pre.toFixed(2)}    涨跌 ${(pctv > 0 ? '+' : '') + pctv.toFixed(2)}%`
      : `    现价 ${lastP.price.toFixed(2)}    均价 ${lastP.avg.toFixed(2)}    昨收 ${pre.toFixed(2)}`;
    ctx.fillText(head + tail, padL, padT + 10);
    if (isMin && typeof fmtVol === 'function' && d.vol) {
      ctx.fillStyle = '#7a8499';
      ctx.fillText(`量 ${fmtVol(d.vol)}    额 ${fmtAmount(d.amt)}    5分钟粒度 · 双击/ESC 返回K线`, padL, padT + 26);
    }
    if (isMin) this.ensureMinlineBack();
    else {
      const bk = document.getElementById('minline-back');
      if (bk) bk.classList.add('hidden');
    }

    // ===== 十字光标：与日K一致（贯穿竖线 + 价区横线 + 轴上价格/涨跌幅标签 + 底部时间标签 + 量柱高亮 + 浮层） =====
    this.bindTrendsHover();
    const hv = this._tvPin || this._tvHover;
    if (hv) {
      const hp = this.trendsPointAt(hv.mx);
      if (hp) {
        const px = x(hp.idx);
        const volY0 = padT + priceH + 14, volY1 = volY0 + volH;
        const inPrice = hv.my >= padT && hv.my <= padT + priceH;   // 鼠标是否在价格区内
        const t = hp.t;
        // 轴上标签（与日K一致：左轴价格、右轴涨跌幅，深底白字）
        const tagL = (ty, text) => {
          ctx.font = '11px Consolas';
          const ly = Math.max(padT, Math.min(ty - 8, padT + priceH - 16));
          ctx.fillStyle = '#334155';
          ctx.fillRect(0, ly, padL - 2, 16);
          ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'right';
          ctx.fillText(text, padL - 6, ly + 12);
        };
        const tagR = (ty, text) => {
          ctx.font = '11px Consolas';
          const ly = Math.max(padT, Math.min(ty - 8, padT + priceH - 16));
          ctx.fillStyle = '#334155';
          ctx.fillRect(W - padR + 2, ly, padR - 2, 16);
          ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'left';
          ctx.fillText(text, W - padR + 6, ly + 12);
        };
        const ty0 = Math.max(padT + 8, Math.min(hv.my, padT + priceH - 8));
        // 十字线：虚线贯穿，样式对齐日K
        ctx.strokeStyle = '#8aa0c8'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, padT); ctx.lineTo(px, volY1); ctx.stroke();   // 竖线（吸附分钟点）
        if (inPrice) {                                                                // 横线（连续跟随鼠标）
          ctx.beginPath(); ctx.moveTo(padL, hv.my); ctx.lineTo(W - padR, hv.my); ctx.stroke();
        }
        ctx.setLineDash([]);
        // 左轴：横线位置对应的价格；右轴：光标所指分钟的涨跌幅
        if (inPrice) {
          const priceAt = up - (hv.my - padT) / priceH * (up - dn);
          tagL(hv.my, priceAt.toFixed(2));
        }
        const pctPt = pre ? (t.price - pre) / pre * 100 : 0;
        tagR(hv.my, (pctPt > 0 ? '+' : '') + pctPt.toFixed(2) + '%');
        // 底部时间轴：光标所指分钟的时间标签
        {
          const tm = timeHM(t.time) || timeAt(t.rel != null ? t.rel : hp.idx);
          ctx.font = '11px Consolas';
          const w = Math.max(ctx.measureText(tm).width + 8, 44);
          const lx = Math.min(Math.max(px - w / 2, padL), W - padR - w);
          ctx.fillStyle = '#334155'; ctx.fillRect(lx, H - 18, w, 15);
          ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'left';
          ctx.fillText(tm, lx + 4, H - 6);
        }
        // 鼠标在量区时高亮该量柱
        if (hv.my > volY0 && hv.my <= volY1 + 6) {
          const bh = t.volume / maxVol * volH;
          ctx.strokeStyle = '#eab308'; ctx.lineWidth = 1;
          ctx.strokeRect(px - bw / 2 - 1.5, volY1 - bh - 1.5, bw + 3, Math.max(3, Math.min(bh + 3, volH)));
          ctx.lineWidth = 1.2;
        }
        // 数值浮层（含涨跌幅，跟随鼠标，防越界）。配色：涨红/跌绿，均价黄，标签灰
        const tm = timeHM(t.time) || (t.time || '');
        const amt = t.amount > 0 ? t.amount : t.price * t.volume * 100;
        const LB = '#8b96ab', NEU = '#cfd6e4';
        const vc = pctPt > 0 ? '#ef4444' : pctPt < 0 ? '#22c55e' : NEU;   // 价/量/额随涨跌
        const pctTxt = (pctPt > 0 ? '+' : '') + pctPt.toFixed(2) + '%';
        const rows = [
          [{ s: `${(this.symbolName || '') + ' ' + tm}${hv === this._tvPin && !(this._tvKb && this._tvKb.active) ? '  📌' : ''}`, c: NEU }],
          [
            { s: '价 ', c: LB }, { s: t.price.toFixed(2), c: vc },
            { s: '   均价 ', c: LB }, { s: t.avg != null ? t.avg.toFixed(2) : '--', c: '#eab308' },
            { s: '   涨跌 ', c: LB }, { s: pctTxt, c: vc }
          ],
          [
            { s: '量 ', c: LB }, { s: fmtVol(t.volume), c: vc },
            { s: '   额 ', c: LB }, { s: amt > 0 ? fmtAmount(amt) : '--', c: vc }
          ]
        ];
        ctx.font = '11px Consolas';
        const rowW = row => row.reduce((w, seg) => w + ctx.measureText(seg.s).width, 0);
        const bwid = Math.max(...rows.map(rowW)) + 16;
        const bhei = rows.length * 15 + 8;
        let bx = hv.mx + 12, by = hv.my - bhei - 6;
        if (bx + bwid > W - 4) bx = hv.mx - bwid - 12;
        if (by < 2) by = hv.my + 14;
        ctx.fillStyle = 'rgba(20,26,35,.93)'; ctx.strokeStyle = '#263041';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, bwid, bhei, 4); else ctx.rect(bx, by, bwid, bhei);
        ctx.fill(); ctx.stroke();
        ctx.textAlign = 'left';
        rows.forEach((row, k) => {
          let cx0 = bx + 8;
          row.forEach(seg => {
            ctx.fillStyle = seg.c;
            ctx.fillText(seg.s, cx0, by + 14 + k * 15);
            cx0 += ctx.measureText(seg.s).width;
          });
        });
      }
    }
  },

  // 鼠标 x → 最近分时点（统一按 rel 距开盘分钟就近）
  trendsPointAt(mx) {
    const d = this.trendsData;
    if (!d || !d.list || !d.list.length) return null;
    const wrap = document.getElementById('trends-wrap');
    if (!wrap) return null;
    const W = wrap.clientWidth;
    const padL = 56, plotW = W - 56 - 56;
    if (plotW <= 0) return null;
    const start = d.auction ? -15 : 0;
    const m = start + (mx - padL) / plotW * (240 - start);
    if (m < start - 3 || m > 243) return null;
    const list = d.list;
    // 历史分时（或存在分钟空洞）：按 rel 最近邻
    let idx = 0;
    for (let i = 1; i < list.length; i++) {
      const ri = list[i].rel != null ? list[i].rel : i;
      const rb = list[idx].rel != null ? list[idx].rel : idx;
      if (Math.abs(ri - m) < Math.abs(rb - m)) idx = i;
    }
    return { idx, t: list[idx] };
  },

  // 分时画布交互：移动悬停即读数，点击钉住（再点同一点取消）
  bindTrendsHover() {
    const canvas = document.getElementById('trends-canvas');
    if (!canvas || canvas.__tvBound) return;
    canvas.__tvBound = true;
    canvas.addEventListener('mousemove', e => {
      if (this._tvKb && this._tvKb.active) {   // 鼠标一动即退出键盘十字光标模式
        this._tvKb.active = false;
        if (this._tvPin && this._tvPin.kb) this._tvPin = null;
      }
      const r = canvas.getBoundingClientRect();
      this._tvHover = { mx: e.clientX - r.left, my: e.clientY - r.top };
      this.drawTrends();
    });
    canvas.addEventListener('mouseleave', () => {
      this._tvHover = null;
      if (this.trendsData) this.drawTrends();
    });
    canvas.addEventListener('click', e => {
      const r = canvas.getBoundingClientRect();
      const pt = { mx: e.clientX - r.left, my: e.clientY - r.top };
      if (this._tvPin && Math.abs(pt.mx - this._tvPin.mx) < 5 && Math.abs(pt.my - this._tvPin.my) < 5) {
        this._tvPin = null;             // 再点同一点 → 取消钉住
      } else {
        this._tvPin = pt;               // 点选量柱 → 钉住数值
      }
      this.drawTrends();
    });
  }
};

// 窗口缩放：只让 klinecharts 按「当前各窗格高度」重排，不写回默认值，
// 这样用户拖动调节好的高度在缩放/切换分时后依然保留。
let paneResizeTimer = null;
window.addEventListener('resize', () => {
  if (ChartMod.mode === 'trends') ChartMod.drawTrends();
  clearTimeout(paneResizeTimer);
  paneResizeTimer = setTimeout(() => { if (ChartMod.chart) ChartMod.chart.resize(); }, 120);
});

// 在分隔条上按下鼠标即视为用户手动调节，此后不再自动覆盖其高度
const SEP_SEL = '#chart-container div[style*="z-index: 20"][style*="ns-resize"]';
document.addEventListener('mousedown', e => {
  const el = e.target;
  if (el && el.closest && el.closest(SEP_SEL)) ChartMod.userDragged = true;
}, true);

// 双击分隔条 → 恢复默认窗格高度，并清除"已手动调节"标记
document.addEventListener('dblclick', e => {
  const el = e.target;
  const sep = el && el.closest ? el.closest(SEP_SEL) : null;
  if (sep && ChartMod.chart && ChartMod.mode === 'kline') {
    ChartMod.userDragged = false;
    ChartMod.resetPaneHeights();
  }
});
