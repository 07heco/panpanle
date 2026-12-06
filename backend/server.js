// 数据代理服务：浏览器端直连东方财富接口会有 CORS 限制，由本服务统一转发
// push2 系列主机偶发不稳定，这里做多镜像轮询 + 重试
const express = require('express');
const path = require('path');
const http = require('http');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const PROJECT_ROOT = path.resolve(process.env.PANPANLE_PROJECT_DIR || path.join(__dirname, '..'));
const CACHE_DIR = path.resolve(process.env.PANPANLE_CACHE_DIR || PROJECT_ROOT);

const parseJson = express.json();
app.use((req, res, next) => req.path === '/api/user/community/upload' && req.method === 'POST'
  ? next() : parseJson(req, res, next));
const cleanSessions = require('./modules/accounts')(app, PROJECT_ROOT, async (secid, day) => {
  const result = await klineResolve(secid, '1', 6000);
  return (result.list || []).filter(point => {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(point.timestamp));
    return date === day;
  }).map(point => ({ t: point.timestamp, price: point.close }));
});
const closeHistory = require('./modules/history')(app, fetchOnce);
const { createMarketLight, isTradingSession } = require('./modules/market-overview-light');
require('./modules/offline')(app, PROJECT_ROOT);
if (process.env.PANPANLE_DISABLE_EQUITY_SCHEDULER !== '1') {
  const { createEquityScheduler } = require('./modules/equity-scheduler');
  const { rebuildAll, beijingDate } = require('./modules/equity-rebuild');
  const equityState = {};
  const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
  const fs = require('node:fs');
  const logFile = path.join(dataDir, 'logs', 'equity-scheduler.log');
  createEquityScheduler({
    state: equityState,
    rebuild: ({ day, write }) => rebuildAll(path.join(dataDir, 'state', 'trade'), {
      write, keepBackups: 3, today: day, allowToday: true, expireThroughToday: false,
      resolveClose: async secid => {
        const result = await klineResolve(secid, '101', 400);
        const closes = {};
        for (const point of result.list || []) {
          const close = Number(point.close);
          if (close > 0) closes[beijingDate(point.timestamp)] = close;
        }
        return closes;
      },
    }),
    lockPath: path.join(dataDir, '.equity-rebuild.lock'),
    log: entry => { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, JSON.stringify({ ts: Date.now(), ...entry }) + '\n'); },
  }).start();
}

const UA = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Referer': 'https://quote.eastmoney.com/',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
};
// 各站 Referer 需与目标域一致，跨站 Referer 反而更像爬虫
const TX_UA = { ...UA, 'Referer': 'https://gu.qq.com/' };
const SINA_UA = { ...UA, 'Referer': 'https://finance.sina.com.cn/' };
const UT = 'fa5fd1943c7b386f172d6893dbfba10b'; // 东财接口通用鉴权参数
const PUSH2_HOSTS = [
  'push2.eastmoney.com',
  '1.push2.eastmoney.com',
  '2.push2.eastmoney.com',
  '3.push2.eastmoney.com',
  'push2delay.eastmoney.com'
];

// 带超时的单次请求
// ===== 上游风控防护 =====
// 某域名被 WAF 命中（403/429/501 等）后，继续密集重试只会加深风控标记、拖慢响应：
// 记一次冷却期，期间直接跳过该域名，让调用方立刻落到备用源。
const HOST_COOLDOWN = new Map();   // host -> 解封时间戳
const WAF_COOLDOWN_MS = { 403: 10 * 60000, 405: 5 * 60000, 429: 10 * 60000, 501: 10 * 60000, 503: 2 * 60000 };
function hostOf(url) { try { return new URL(url).host; } catch (e) { return ''; } }
// 同域最小请求间隔：突发并发（如一次打开多只票）最容易触发风控，这里错峰排队
const HOST_LAST_MS = new Map();
const HOST_MIN_GAP = 100;
async function hostThrottle(host) {
  const last = HOST_LAST_MS.get(host) || 0;
  // 等待上限 400ms：只做“轻微错峰”，不排队堆积（批量任务一次几十个请求时，
  // 若按到达顺序无限预约时间片，会把后续单笔请求（如打开某只票的 K 线）拖到十几秒）
  const wait = Math.min(400, last + HOST_MIN_GAP - Date.now());
  HOST_LAST_MS.set(host, Date.now() + Math.max(wait, 0));
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
async function fetchOnce(url, timeout = 6000, headers = UA) {
  const host = hostOf(url);
  const until = HOST_COOLDOWN.get(host);
  if (until && until > Date.now()) throw new Error('host cooling ' + host);
  await hostThrottle(host);
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) {
    const ms = WAF_COOLDOWN_MS[res.status];
    if (ms) {
      HOST_COOLDOWN.set(host, Date.now() + ms);
      console.log(`[guard] ${host} 返回 ${res.status}，冷却 ${Math.round(ms / 60000)} 分钟`);
    }
    throw new Error('upstream ' + res.status);
  }
  return res.json();
}

// push2 系列接口：多主机轮询重试
// push2 熔断：全主机扫一轮都失败 → 90 秒内直接快速失败，让调用方立刻走本地骨架/榜单兜底。
// 否则东财 WAF 全断时，每个列表请求都要先空耗 3 轮超时（全A股首屏需 4-5 秒，纯浪费）。
let PUSH2_BREAK_UNTIL = 0;
const push2CircuitOpen = () => Date.now() < PUSH2_BREAK_UNTIL;
async function fetchPush2(path) {
  if (push2CircuitOpen()) throw new Error('push2 circuit open（东财不可达，熔断中）');
  let lastErr;
  for (let i = 0; i < PUSH2_HOSTS.length; i++) {
    const host = PUSH2_HOSTS[i];
    try {
      const j = await fetchOnce(`https://${host}${path}`);
      if (j && (j.data !== undefined || j.rc !== undefined)) { PUSH2_BREAK_UNTIL = 0; return j; }
      lastErr = new Error(host + ' 返回异常');
    } catch (e) { lastErr = e; }
  }
  PUSH2_BREAK_UNTIL = Date.now() + 90 * 1000;   // 全部主机失败：熔断 90 秒
  throw lastErr || new Error('所有上游主机均失败');
}

// push2his（历史数据）主机较稳定，单主机 + 重试
async function fetchPush2His(path, tries = 2) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fetchOnce(`https://push2his.eastmoney.com${path}`, 8000); }
    catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// 腾讯 K 线（备用源，前复权）：klt 101=日 102=周 103=月 30/60=分钟
function txKlineTs(s) {
  if (/^\d{12}$/.test(s)) return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)).getTime();
  return new Date(s.replace(/-/g, '/')).getTime();
}
// 腾讯 K 线的等价路径候选（同一域名下 WAF 按 path 规则命中，换等价 path 即可绕过）：
//   newfqkline → 前复权，规则未覆盖，首选
//   fqkline    → 前复权，旧路径，今天被 501 风控
//   kline      → 不复权，老接口，通常仍可用
const TX_HOSTS = ['https://web.ifzq.gtimg.cn', 'https://ifzq.gtimg.cn', 'https://proxy.finance.qq.com/ifzqgtimg'];
function txPathCandidates(c, klt, lmt) {
  if (klt === '1' || klt === '5' || klt === '15' || klt === '30' || klt === '60') {
    const n = Math.min(lmt, 640);    // mkline 服务端硬上限 640，传大了会被截成 320
    return [{ path: `/appstock/app/kline/mkline?param=${c},m${klt},,${n}`, key: 'm' + klt }];
  }
  const p = klt === '102' ? 'week' : klt === '103' ? 'month' : 'day';
  return [
    { path: `/appstock/app/newfqkline/get?param=${c},${p},,,${lmt},qfq`, key: 'qfq' + p },
    { path: `/appstock/app/fqkline/get?param=${c},${p},,,${lmt},qfq`, key: 'qfq' + p },
    { path: `/appstock/app/kline/kline?param=${c},${p},,,${lmt}`, key: p }
  ];
}
async function txKline(secid, klt, lmt) {
  const c = toTxSymbol(secid);
  for (const base of TX_HOSTS) {
    for (const cand of txPathCandidates(c, klt, lmt)) {
      try {
        const body = await fetchOnce(base + cand.path, 8000, TX_UA);
        const d = body && body.data && body.data[c];
        if (!d) continue;
        const rows = d[cand.key] || d[cand.key.replace('qfq', '')];
        if (!rows || !rows.length) continue;
        return rows.map(r => ({
          timestamp: txKlineTs(r[0]), open: +r[1], close: +r[2], high: +r[3], low: +r[4],
          volume: +r[5], amount: 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0
        }));
      } catch (e) { /* 换下一个 host / 路径 */ }
    }
  }
  throw new Error('tx kline empty');
}

// K 线历史：klt 101=日 102=周 103=月 30=30分 60=60分；fqt=1 前复权
// 北交所换码迁移：旧码 43/8xxxxx → 新码 920xxx（官方规则保留后三位）
async function emKline(secid, klt, lmt) {
  const path = `/api/qt/stock/kline/get?secid=${secid}&klt=${klt}&fqt=1&lmt=${lmt}&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61`;
  const j = await fetchPush2His(path);
  const d = j.data || {};
  const list = (d.klines || []).map(s => {
    const p = s.split(',');
    return {
      timestamp: new Date(p[0].replace(/-/g, '/')).getTime(),
      open: +p[1], close: +p[2], high: +p[3], low: +p[4],
      volume: +p[5], amount: +p[6], amplitude: +p[7],
      pctChg: +p[8], chg: +p[9], turnover: +p[10]
    };
  });
  if (!list.length) throw new Error('data empty');
  return { symbol: d.code, name: d.name, list };
}

// 新浪 K 线兜底（东财 push2his 与腾讯 fqkline 全被 WAF 风控时启用）：
// quotes.sina.cn getKLineData 支持 scale=5/15/30/60/240（240=日K），**不复权**、无成交额；
// 周/月线由日K自行聚合（新浪无原生周月线）。
function aggKlineWeekMonth(list, mode) {
  const out = [];
  let cur = null;
  for (const k of list) {
    const d = new Date(k.timestamp);
    let key;
    if (mode === 'week') {
      const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
      key = monday.getTime();
    } else if (mode === 'year') {
      key = d.getFullYear();                                 // 年K：自然年聚合，时间戳取该年首根K线
    } else {
      key = d.getFullYear() * 100 + (d.getMonth() + 1);
    }
    if (!cur || cur.key !== key) {
      if (cur) out.push(cur.row);
      cur = { key, row: { timestamp: k.timestamp, open: k.open, close: k.close, high: k.high, low: k.low,
        volume: k.volume, amount: 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0 } };
    } else {
      cur.row.close = k.close;
      cur.row.high = Math.max(cur.row.high, k.high);
      cur.row.low = Math.min(cur.row.low, k.low);
      cur.row.volume += k.volume;
    }
  }
  if (cur) out.push(cur.row);
  return out;
}
async function sinaKline(secid, klt, lmt) {
  const sym = toTxSymbol(secid);
  // 1 分钟无任何在线源（新浪最小 5 分钟），拿 5 分钟冒充会画出错误粒度，宁可报错
  if (klt === '1') throw new Error('no 1m source');
  // 新浪 scale 只支持 5/15/30/60/240：10 分钟用 5 分钟聚合；101=日K → scale 240
  // （漏映射时兜底 5 会把日K画成 5 分钟线——指数不在本地库，落到此源时即暴露）
  const isAgg = klt === '102' || klt === '103' || klt === '104';
  const scale = isAgg ? 240 : (klt === '101' ? 240 : (['5', '15', '30', '60'].includes(klt) ? +klt : 5));
  const need = Math.min(800, isAgg ? +lmt * 6 : +lmt);   // 周/月/年聚合需更多日K根数
  const url = `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${sym}&scale=${scale}&ma=no&datalen=${need}`;
  const raw = await fetchOnce(url, 10000, SINA_UA);   // 走统一防护：被风控时同样进冷却
  if (!Array.isArray(raw) || !raw.length) throw new Error('sina kline empty');
  const list = raw.map(r => ({
    timestamp: new Date(String(r.day).replace(/-/g, '/')).getTime(),
    open: +r.open, close: +r.close, high: +r.high, low: +r.low,
    volume: +r.volume, amount: 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0
  }));
  let out;
  if (isAgg) out = aggKlineWeekMonth(list, klt === '102' ? 'week' : klt === '103' ? 'month' : 'year');
  else if (klt === '10') out = aggMinObjs(list, 10);
  else out = list.slice(-lmt);
  if (!out.length) throw new Error('sina kline empty');
  return out;
}

// ===== K 线本地缓存 + 增量拉取 =====
// 首次按需全量拉取落盘；此后同一「股票+周期」只补最近 N 根并与缓存合并。
// 效果：单次数据量从 320 根降到 40 根（约 -87%），且缓存新鲜期内零上游请求，风控触发概率大幅下降。
// 前复权陷阱：除权后历史价格会被整体重算，靠「重叠区间收盘价比对」发现，不一致即自动全量刷新。
const KL_CACHE_FILE = path.join(CACHE_DIR, '.kline-cache.json');
const KL_CACHE = new Map();        // `${secid}|${klt}` -> { ts, src, list }
const KL_INFLIGHT = new Map();     // 同 key 并发请求合并
const KL_MAX_KEYS = 300;           // 落盘条目上限（LRU 淘汰；单票最多 640 根，约 30KB，整体 ~9MB）
let klSaveTimer = null;

// 磁盘用紧凑数组 [ts, o, c, h, l, v, amount]，体积约为对象格式的 1/3。
// 第 7 位是成交额（元）：只有东财源带回真实值，其余源为 0（由 fillKlineAmount 估算补全）。
function loadKlineCache() {
  try {
    const j = JSON.parse(fs.readFileSync(KL_CACHE_FILE, 'utf8'));
    for (const [k, v] of Object.entries(j)) {
      if (!v || !Array.isArray(v.list) || !v.list.length) continue;
      const list = v.list.map(b => (Array.isArray(b)
        ? { timestamp: b[0], open: b[1], close: b[2], high: b[3], low: b[4], volume: b[5], amount: b[6] || 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0 }
        : b));   // 兼容旧的对象格式
      KL_CACHE.set(k, { ts: v.ts, src: v.src, list });
    }
    console.log(`[kline-cache] 载入 ${KL_CACHE.size} 组本地 K 线`);
  } catch (e) { /* 首次运行：无缓存文件 */ }
}
function saveKlineCache() {
  try {
    if (KL_CACHE.size > KL_MAX_KEYS) {
      const entries = [...KL_CACHE.entries()].sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
      for (const [k] of entries.slice(0, KL_CACHE.size - KL_MAX_KEYS)) KL_CACHE.delete(k);
    }
    const out = {};
    for (const [k, v] of KL_CACHE) {
      out[k] = { ts: v.ts, src: v.src, list: v.list.map(b => [b.timestamp, b.open, b.close, b.high, b.low, b.volume, b.amount || 0]) };
    }
    fs.writeFileSync(KL_CACHE_FILE, JSON.stringify(out));
  } catch (e) { console.log('[kline-cache] 写盘失败：' + e.message); }
}
function scheduleKlineSave() {
  if (klSaveTimer) return;
  klSaveTimer = setTimeout(() => { klSaveTimer = null; saveKlineCache(); }, 3000);   // 合并写盘，避免高频 IO
}
// 缓存有效期：盘中短、非盘中长；分钟线同样处理
function klineFreshMs(klt) {
  const d = new Date(Date.now() + 8 * 3600000);            // 转中国时区
  const hm = d.getUTCHours() * 60 + d.getUTCMinutes();     // getUTC* 作用于已偏移的时间 = 北京时间
  const wd = d.getUTCDay();
  const trading = wd >= 1 && wd <= 5 && hm >= 555 && hm <= 905;   // 9:15–15:05
  return trading ? 30 * 1000 : 30 * 60000;
}
// 增量合并：重叠 K 线收盘价不一致 = 前复权被重算（除权），返回 reset 让调用方全量刷新
function mergeKlineBars(oldList, newList) {
  if (!oldList.length) return { list: newList, reset: false };
  const oldMap = new Map(oldList.map(b => [b.timestamp, b]));
  for (const n of newList) {
    const o = oldMap.get(n.timestamp);
    if (o && Math.abs(o.close - n.close) > Math.max(0.005, Math.abs(o.close) * 0.002)) {
      return { list: newList, reset: true };
    }
  }
  const merged = new Map(oldMap);
  for (const n of newList) merged.set(n.timestamp, n);     // 同一根用新值（当日未收盘会变）
  return { list: [...merged.values()].sort((a, b) => a.timestamp - b.timestamp), reset: false };
}
function incrBarsFor(klt) {
  if (klt === '102') return 12;        // 周线补 12 根≈3 个月
  if (klt === '103') return 6;         // 月线补 6 根
  if (klt === '104') return 4;         // 年线补 4 根
  if (klt === '30' || klt === '60') return 60;
  return 40;                           // 日线补 40 根≈2 个月，覆盖长假与停牌
}

// ===== 本地全历史日线库（market-data 数据集：5708 只，1990-12-19 起）=====
// 在线源（腾讯 newfqkline）单次最多 640 根，日K只能看 2.6 年。
// 数据集导出为 hist-day.bin（每根 24 字节：日期u32 + 开/收/高/低 i32(×1000) + 量 f32），
// idx 记录每只票的字节偏移与根数 → 按需随机读一只票，几十 KB、毫秒级。
// 日/周/月 K 优先走本地全历史，再用腾讯 qfq 增量补最新一段（重叠价比对自动重定基）。
// market-data 数据根：优先项目目录内（桌面自包含副本），否则退到上级目录（开发工作区布局）
const MARKET_DATA = path.resolve(process.env.PANPANLE_MARKET_DATA_DIR ||
  (fs.existsSync(path.join(PROJECT_ROOT, 'market-data'))
    ? path.join(PROJECT_ROOT, 'market-data') : path.join(PROJECT_ROOT, '..', 'market-data')));
const HIST_BIN = path.join(MARKET_DATA, 'hist-day.bin');
const HIST_IDX_FILE = path.join(MARKET_DATA, 'hist-day.idx.json');
let HIST_IDX = null, HIST_FD = null;
function loadHistIndex() {
  try {
    HIST_IDX = JSON.parse(fs.readFileSync(HIST_IDX_FILE, 'utf8'));
    console.log(`[hist] 本地全历史日线库就绪：${Object.keys(HIST_IDX).length} 只`);
  } catch (e) { console.log('[hist] 无本地历史库，日/周/月线退回在线源（仅 640 根）'); }
}
const DAY_FULL = new Map();      // code -> { ts, src, list(紧凑数组[ts,o,c,h,l,v]), raw }
const DAY_FULL_MAX = 80;         // 内存 LRU：80 只全历史
// 本地库只有个股：代码不带市场，而 1.000001(上证指数) 与 0.000001(平安银行) 同码，
// 必须按市场前缀区分，指数一律不用本地库（否则指数的日K会显示成某只股票）
function histCodeOf(secid) {
  const [mkt, code] = String(secid).split('.');
  if (!/^\d{6}$/.test(code || '')) return null;
  if (mkt === '1' && /^(60|68)/.test(code)) return code;            // 沪市个股/科创板
  if (mkt === '0' && /^(00|30|4|8|92)/.test(code)) return code;     // 深市个股/创业板/北交所
  return null;                                                      // 指数等
}
function histGet(code) {
  if (!HIST_IDX) return null;
  const e = HIST_IDX[code];
  if (!e) return null;
  let hit = DAY_FULL.get(code);
  if (hit) { DAY_FULL.delete(code); DAY_FULL.set(code, hit); return hit; }
  try {
    if (!HIST_FD) HIST_FD = fs.openSync(HIST_BIN, 'r');
    const buf = Buffer.alloc(e[1] * 24);
    fs.readSync(HIST_FD, buf, 0, buf.length, e[0]);
    const list = new Array(e[1]);
    for (let i = 0; i < e[1]; i++) {
      const o = i * 24;
      const ymd = buf.readUInt32LE(o);
      const ts = new Date(Math.floor(ymd / 10000), Math.floor(ymd / 100) % 100 - 1, ymd % 100).getTime();
      list[i] = [ts, buf.readInt32LE(o + 4) / 1000, buf.readInt32LE(o + 8) / 1000,
                 buf.readInt32LE(o + 12) / 1000, buf.readInt32LE(o + 16) / 1000, buf.readFloatLE(o + 20)];
    }
    hit = { ts: 0, src: 'local', list, raw: e[2] === 1 };
    DAY_FULL.set(code, hit);
    if (DAY_FULL.size > DAY_FULL_MAX) DAY_FULL.delete(DAY_FULL.keys().next().value);
    return hit;
  } catch (err) { return null; }
}
const barToObj = a => ({ timestamp: a[0], open: a[1], close: a[2], high: a[3], low: a[4], volume: a[5], amount: 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0 });
// 并入在线增量（qfq 对象数组）：同 ts 覆盖（盘中实时刷新当日），新 ts 追加；
// 重叠段整体轻微偏移 = 期间发生除权、qfq 重定基 → 早于增量段的历史按比例整体缩放
function histMergeLive(hit, live) {
  if (!live || !live.length) return;
  const list = hit.list;
  const lastTs = list.length ? list[list.length - 1][0] : 0;
  const idxMap = new Map();
  for (let i = 0; i < list.length; i++) idxMap.set(list[i][0], i);
  let firstLive = Infinity;
  const ratios = [];
  for (const b of live) {
    if (b.timestamp < firstLive) firstLive = b.timestamp;
    const i = idxMap.get(b.timestamp);
    if (i !== undefined && list[i][2] > 0 && b.close > 0) ratios.push(b.close / list[i][2]);
  }
  if (!hit.raw && ratios.length) {
    ratios.sort((a, b) => a - b);
    const med = ratios[ratios.length >> 1];
    const spread = ratios[ratios.length - 1] / Math.max(ratios[0], 1e-9);
    if (spread < 1.005 && Math.abs(med - 1) > 0.002) {
      for (const r of list) {
        if (r[0] < firstLive) { r[1] *= med; r[2] *= med; r[3] *= med; r[4] *= med; }
      }
    }
  }
  for (const b of live) {
    const row = [b.timestamp, b.open, b.close, b.high, b.low, b.volume];
    const i = idxMap.get(b.timestamp);
    if (i !== undefined) list[i] = row;
    else if (b.timestamp > lastTs) { idxMap.set(b.timestamp, list.length); list.push(row); }
  }
  hit._dayClose = null;      // 日K变了：分钟线复权基准要重算
}
// 日/周/月：本地全历史 + 增量。返回 null = 本地库没有这只票，走在线源
async function klineResolveHist(sid, klt, want) {
  const hit = histGet(histCodeOf(sid));
  if (!hit || hit.list.length < 200) return null;
  if (!hit.ts || Date.now() - hit.ts >= klineFreshMs(klt)) {
    try {
      // 只用腾讯 qfq 增量：与本地口径一致（东财不可达、新浪不复权不能混入）
      const got = await txKline(sid, '101', 40);
      histMergeLive(hit, got);
      hit.src = 'local+tencent';
    } catch (e) { /* 上游被风控/离线：本地历史仍完整可用 */ }
    hit.ts = Date.now();   // 成败都给新鲜期，避免每次请求都打上游
  }
  if (klt === '101') return { list: hit.list.slice(-want).map(barToObj), src: hit.src };
  const objs = hit.list.map(barToObj);
  return { list: aggKlineWeekMonth(objs, klt === '102' ? 'week' : klt === '103' ? 'month' : 'year').slice(-want), src: hit.src };
}

// ===== 指数日K本地库（market-data/index-day：每指数一个 JSON 全历史，回看秒开）=====
// 指数不在个股日线库（histCodeOf 为 null），此前只能靠在线源单次 ≤640 根，
// 导致指数日K只剩约 2025-09 以后的数据。本库首次访问/启动时按日期区间分页
// （腾讯 fqkline 单次硬上限 2000 根）把全历史拉下来落盘，之后每日增量合并。
const IDX_DAY_DIR = path.join(MARKET_DATA, 'index-day');
const IDX_DAY_MEM = new Map();   // sid -> { ts, list(紧凑数组 [ts,o,c,h,l,v]) }
const IDX_MAJOR = ['1.000001', '0.399001', '0.399006', '1.000688', '1.000300', '1.000905', '1.000852', '0.399005', '0.899050', '1.000016'];   // 启动预取的主要指数
function isIndexLikeSecid(secid) {
  const [mkt, code] = String(secid).split('.');
  if (!/^\d{6}$/.test(code || '') || histCodeOf(secid)) return false;
  if (mkt === '1' && /^000/.test(code)) return true;        // 上证指数系（000001 上证、000300 沪深300、000688 科创50…）
  if (mkt === '0' && /^(399|899)/.test(code)) return true;  // 深证系（399001 成指、399006 创业板指…）与北证（899050 北证50）
  return false;
}
function idxDayPath(sid) { return path.join(IDX_DAY_DIR, `${sid}.json`); }
function idxDayLoad(sid) {
  try {
    const j = JSON.parse(fs.readFileSync(idxDayPath(sid), 'utf8'));
    if (Array.isArray(j.list) && j.list.length) return { ts: j.ts || 0, list: j.list };
  } catch (e) { /* 尚无落盘 */ }
  return { ts: 0, list: [] };
}
function idxDaySave(sid, e) {
  try {
    fs.mkdirSync(IDX_DAY_DIR, { recursive: true });
    fs.writeFileSync(idxDayPath(sid), JSON.stringify(e));
  } catch (err) { console.log('[idx-day] 落盘失败 ' + sid + ': ' + err.message); }
}
function idxBarsToCompact(objs) { return objs.map(b => [b.timestamp, b.open, b.close, b.high, b.low, b.volume]); }
function idxMergeCompact(oldList, objs) {   // 老紧凑数组 + 新对象列表 → 合并去重排序（同根用新值，覆盖当日未收盘）
  const m = new Map();
  for (const r of oldList) m.set(r[0], r);
  for (const b of objs) m.set(b.timestamp, [b.timestamp, b.open, b.close, b.high, b.low, b.volume]);
  return [...m.values()].sort((a, b) => a[0] - b[0]);
}
// 腾讯日期区间抓取（fqkline/newfqkline 带 start/end 时 count ≤ 2000；start/end 空 = 最新往前）。
// 北证指数（899xxx）历史只在 newfqkline 有，fqkline 只回最新 1 根 —— 两条路径都试。
async function txKlineRange(secid, start, end, count) {
  const c = toTxSymbol(secid);
  const n = Math.min(count, 2000);
  const paths = [
    `/appstock/app/newfqkline/get?param=${c},day,${start},${end},${n},qfq`,
    `/appstock/app/fqkline/get?param=${c},day,${start},${end},${n},qfq`
  ];
  for (const base of TX_HOSTS) {
    for (const p of paths) {
      try {
        const body = await fetchOnce(base + p, 10000, TX_UA);
        const d = body && body.data && body.data[c];
        if (!d) continue;
        const rows = d.qfqday || d.day || [];
        if (!rows.length) continue;
        return rows.map(r => ({
          timestamp: txKlineTs(r[0]), open: +r[1], close: +r[2], high: +r[3], low: +r[4],
          volume: +r[5], amount: 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0
        }));
      } catch (e) { /* 换下一个 host / 路径 */ }
    }
  }
  throw new Error('tx range empty');
}
// 指数全历史抓取：东财可恢复时一次 10000 根；否则腾讯倒序分页直到 1990 年
async function idxFetchFull(sid) {
  try {
    const r = await emKline(sid, '101', 10000);
    if (r.list && r.list.length) return r.list;
  } catch (e) { /* 东财熔断/风控：走腾讯分页 */ }
  const all = new Map();
  let end = '';
  for (let page = 0; page < 15; page++) {
    const rows = await txKlineRange(sid, '', end, 2000);
    for (const b of rows) all.set(b.timestamp, b);
    if (rows.length < 2000) break;                    // 不足一页 = 已到最早
    const d = new Date(rows[0].timestamp);
    d.setDate(d.getDate() - 1);
    end = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (rows[0].timestamp <= Date.UTC(1990, 11, 19)) break;
  }
  const list = [...all.values()].sort((a, b) => a.timestamp - b.timestamp);
  if (!list.length) throw new Error('idx full empty');
  return list;
}
// 指数日/周/月K解析：本地库优先 → 过期增量合并 → 缺失全量抓取落盘
async function klineResolveIndex(sid, klt, want) {
  if (!isIndexLikeSecid(sid)) return null;
  let e = IDX_DAY_MEM.get(sid);
  if (!e) { e = idxDayLoad(sid); IDX_DAY_MEM.set(sid, e); }
  if (!e.list.length || Date.now() - e.ts >= klineFreshMs('101')) {
    if (!e.list.length) {
      try {
        const full = await idxFetchFull(sid);
        e.list = idxBarsToCompact(full);
        e.ts = Date.now();
        idxDaySave(sid, e);
        console.log(`[idx-day] ${sid} 全历史落盘 ${e.list.length} 根`);
      } catch (err) { /* 上游全部失败：下次请求再试 */ }
    } else {
      try {
        const live = await txKline(sid, '101', 60);
        e.list = idxMergeCompact(e.list, live);
        e.ts = Date.now();
        idxDaySave(sid, e);
      } catch (err) { e.ts = Date.now(); }   // 上游被风控：本地历史仍完整可用
    }
  }
  if (!e.list.length) return null;
  if (klt === '101') return { list: e.list.slice(-want).map(barToObj), src: 'local+tencent' };
  const objs = e.list.map(barToObj);
  return { list: aggKlineWeekMonth(objs, klt === '102' ? 'week' : klt === '103' ? 'month' : 'year').slice(-want), src: 'local+tencent' };
}
// 启动后台预取主要指数全历史（串行限速，不打爆上游）
async function prefetchIdxDay() {
  for (const sid of IDX_MAJOR) {
    try {
      let e = IDX_DAY_MEM.get(sid) || idxDayLoad(sid);
      IDX_DAY_MEM.set(sid, e);
      if (e.list.length && Date.now() - e.ts < klineFreshMs('101')) continue;
      if (!e.list.length) {
        const full = await idxFetchFull(sid);
        e.list = idxBarsToCompact(full);
        e.ts = Date.now();
        idxDaySave(sid, e);
        console.log(`[idx-day] ${sid} 预取落盘 ${e.list.length} 根`);
      } else {
        const live = await txKline(sid, '101', 60);
        e.list = idxMergeCompact(e.list, live);
        e.ts = Date.now();
        idxDaySave(sid, e);
        console.log(`[idx-day] ${sid} 增量合并至 ${e.list.length} 根`);
      }
    } catch (err) { console.log(`[idx-day] ${sid} 预取失败: ${err.message}`); }
    await new Promise(r => setTimeout(r, 400));
  }
}

// ===== 本地分钟库（market-data/min：1/5/15/30/60 分钟）=====
// 腾讯 mkline 单次上限 640 根且 end 参数无效（1 分钟仅 2.7 天、5 分钟 13 天、60 分钟半年），
// 靠 fetch_min.js 每天跑一次把最新 640 根并入本地库，历史逐日累积。
// 记录 24 字节：ts u32(本地秒) + 开/收/高/低 i32(×1000) + 量 f32
const MIN_DIR = path.join(MARKET_DATA, 'min');
const MIN_PERIODS = ['1', '5', '15', '30', '60'];
const MIN_IDX = {};              // period -> { code: [字节偏移, 根数] }
const MIN_FD = {};               // period -> 文件句柄
const MIN_BIN_CACHE = new Map();     // `${code}|${period}` -> { ts, list }
const MIN_BIN_CACHE_MAX = 120;

function loadMinIndex() {
  const ok = [];
  for (const p of MIN_PERIODS) {
    try {
      const idx = JSON.parse(fs.readFileSync(path.join(MIN_DIR, `m${p}.idx.json`), 'utf8'));
      MIN_IDX[p] = idx.codes || {};
      ok.push(p);
    } catch (e) { /* 该周期未导出 */ }
  }
  if (ok.length) {
    const seg = ok.reduce((s, p) => s + Object.keys(MIN_IDX[p]).length, 0);
    console.log(`[min] 本地分钟库就绪：${ok.map(p => p + '分').join('/')}，${seg} 段`);
  }
}

// 分钟库存的是不复权原始价（腾讯 mkline 无复权参数），而日K是前复权 —— 混在一起会跳空。
// 对齐办法：按交易日算 scale = 日K前复权收盘 ÷ 该日分钟线最后一根收盘，整日价格等比缩放。
// 返回新数组（不改原对象，避免污染缓存）；实时增量也是原始价，所以必须在合并之后调用。
function minAdjustToQfq(list, code) {
  const h = histGet(code);
  if (!h || !h.list.length) return list;
  if (!h._dayClose) {
    const m = new Map();
    for (const r of h.list) {
      const d = new Date(r[0]);
      m.set(d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(), r[2]);
    }
    h._dayClose = m;
  }
  const dc = h._dayClose;
  const keyOf = (ts) => { const d = new Date(ts); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
  const lastRaw = new Map();
  for (const b of list) lastRaw.set(keyOf(b[0]), b[2]);
  const scales = new Map();
  for (const [k, raw] of lastRaw) {
    const q = dc.get(k);
    scales.set(k, q > 0 && raw > 0 ? q / raw : 1);
  }
  return list.map((b) => {
    const s = scales.get(keyOf(b[0]));
    if (!s || Math.abs(s - 1) < 1e-6) return b;
    const r = (x) => +(x * s).toFixed(3);      // 缩放后会带一长串小数，保留 3 位与日K一致
    return [b[0], r(b[1]), r(b[2]), r(b[3]), r(b[4]), b[5]];
  });
}

function minGet(code, period) {
  const idx = MIN_IDX[period];
  const e = idx && idx[code];
  if (!e) return null;
  const key = `${code}|${period}`;
  const cached = MIN_BIN_CACHE.get(key);
  if (cached) { MIN_BIN_CACHE.delete(key); MIN_BIN_CACHE.set(key, cached); return cached; }
  try {
    // 不长期持有 fd：分钟库每天会被 export_min.js 整文件替换，Windows 下打开着就 rename 不了
    const fd = fs.openSync(path.join(MIN_DIR, `m${period}.bin`), 'r');
    const n = e[1];
    const buf = Buffer.alloc(n * 24);
    fs.readSync(fd, buf, 0, buf.length, e[0]);
    fs.closeSync(fd);
    const list = new Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 24;
      list[i] = [buf.readUInt32LE(o) * 1000, buf.readInt32LE(o + 4) / 1000, buf.readInt32LE(o + 8) / 1000,
                 buf.readInt32LE(o + 12) / 1000, buf.readInt32LE(o + 16) / 1000, buf.readFloatLE(o + 20)];
    }
    const hit = { ts: 0, list };
    MIN_BIN_CACHE.set(key, hit);
    if (MIN_BIN_CACHE.size > MIN_BIN_CACHE_MAX) MIN_BIN_CACHE.delete(MIN_BIN_CACHE.keys().next().value);
    return hit;
  } catch (err) { return null; }
}

// 分钟线聚合：5 分钟 -> 10 分钟等。桶按"距 9:30 的分钟数"，午休天然分段（13:00 = 第 210 分钟）
// 注意：分钟内 K 线的时间戳是区间「结束」时刻（09:35 = 09:30~09:35），
// 所以要先减掉 base 分钟再分桶，否则 09:35 会被单独切成一根、全天多出 2 根。
function aggMinuteBars(list, n, base = 5) {
  const out = [];
  let cur = null;
  for (const b of list) {
    const d = new Date(b[0]);
    const dayKey = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    const mins = d.getHours() * 60 + d.getMinutes() - 570 - base;
    const key = dayKey * 1000 + Math.floor(mins / n);
    if (cur && cur.key === key) {
      cur.b[2] = b[2];                                  // close
      cur.b[3] = Math.max(cur.b[3], b[3]);              // high
      cur.b[4] = Math.min(cur.b[4], b[4]);              // low
      cur.b[5] += b[5];                                 // volume
      cur.b[0] = b[0];                                  // 用桶内最后一根的时间做标签
    } else {
      cur = { key, b: [b[0], b[1], b[2], b[3], b[4], b[5]] };
      out.push(cur.b);
    }
  }
  return out;
}

// 对象数组版聚合（在线兜底源用）
function aggMinObjs(list, n) {
  const arr = list.map(b => [b.timestamp, b.open, b.close, b.high, b.low, b.volume]);
  return aggMinuteBars(arr, n).map(a => ({
    timestamp: a[0], open: a[1], close: a[2], high: a[3], low: a[4], volume: a[5],
    amount: 0, amplitude: 0, pctChg: 0, chg: 0, turnover: 0,
  }));
}

// 并入实时增量（对象数组）：同 ts 覆盖（当日未收盘会变）、新 ts 追加
function minMergeLive(hit, live) {
  if (!live || !live.length) return;
  const map = new Map(hit.list.map(r => [r[0], r]));
  for (const b of live) map.set(b.timestamp, [b.timestamp, b.open, b.close, b.high, b.low, b.volume]);
  hit.list = [...map.values()].sort((a, b) => a[0] - b[0]);
}

async function klineResolveMin(sid, klt, want) {
  const code = histCodeOf(sid);
  if (!code) return null;                       // 指数等不在本地库
  const period = klt === '10' ? '5' : klt;      // 10 分钟由 5 分钟聚合
  const hit = minGet(code, period);
  if (!hit || !hit.list.length) return null;
  if (!hit.ts || Date.now() - hit.ts >= klineFreshMs(klt)) {
    try {
      const live = await txKline(sid, period, 320);
      minMergeLive(hit, live);
    } catch (e) { /* 上游被风控：本地历史仍完整 */ }
    hit.ts = Date.now();
  }
  let list = hit.list;
  if (klt === '10') list = aggMinuteBars(list, 10);
  // 前复权对齐放在最后：实时增量本身是不复权价，先缩放会被它覆盖掉
  const adj = minAdjustToQfq(list.slice(-want), code);
  return { list: adj.map(barToObj), src: 'local+tencent' };
}

// 取一批 K 线：返回 { list, src, fetched }
async function klineFetch(sid, klt, n) {
  const sources = [
    ['eastmoney', async () => (await emKline(sid, klt, n)).list],
    ['tencent', () => txKline(sid, klt, n)],
    ['sina', () => sinaKline(sid, klt, n)]
  ];
  let lastErr;
  for (const [name, fn] of sources) {
    try {
      const list = await fn();
      if (list && list.length) return { list, src: name, fetched: list.length };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('all kline sources failed');
}

// 核心：缓存命中即返回；过期则增量合并；首次或复权重算则全量
async function klineResolve(sid, klt, want) {
  // 日/周/月/年优先走本地全历史库（在线源单次仅 640 根，覆盖不了全历史）
  if (klt === '101' || klt === '102' || klt === '103' || klt === '104') {
    const r = await klineResolveHist(sid, klt, want);
    if (r) return { list: r.list, src: r.src, cached: false, fetched: 0 };
    const ri = await klineResolveIndex(sid, klt, want);   // 指数走指数日K本地库（market-data/index-day）
    if (ri) return { list: ri.list, src: ri.src, cached: false, fetched: 0 };
    if (klt === '104') {
      // 年K兜底：本地两库都没有（ETF等）→ 拉在线日K全量后按年聚合
      try {
        const d = await klineFetch(sid, '101', 10000);
        return { list: aggKlineWeekMonth(d.list, 'year').slice(-want), src: d.src + '+agg', cached: false, fetched: d.fetched };
      } catch (e) { /* 落到通用路径 */ }
    }
  }
  // 分钟线优先走本地分钟库（1/5/10/15/30/60），同样只用 640 根补最新一段
  if (klt === '1' || klt === '5' || klt === '10' || klt === '15' || klt === '30' || klt === '60') {
    const r = await klineResolveMin(sid, klt, want);
    if (r) return { list: r.list, src: r.src, cached: false, fetched: 0 };
  }
  const key = `${sid}|${klt}`;
  const hit = KL_CACHE.get(key);
  const enough = hit && hit.list.length >= Math.min(want, 120);
  const fresh = enough && Date.now() - hit.ts < klineFreshMs(klt);
  if (fresh) return { list: hit.list.slice(-want), src: hit.src, cached: true, fetched: 0 };

  const incr = enough && hit.list.length >= want * 0.6;
  const n = incr ? Math.min(want, incrBarsFor(klt)) : want;
  let got = await klineFetch(sid, klt, n);
  let list = got.list;

  if (incr) {
    const m = mergeKlineBars(hit.list, got.list);
    list = m.list;
    if (m.reset) {
      // 检测到复权重算：用同一源补一次全量，失败则退回增量结果（仍可显示，只是历史段待下次刷新）
      try {
        const full = await klineFetch(sid, klt, Math.max(want, 320));
        if (full.list.length > list.length) { list = full.list; got = full; }
      } catch (e) { /* 保留增量结果 */ }
    }
  }
  if (list.length > Math.max(want, 320, 800)) list = list.slice(-Math.max(want, 800));
  KL_CACHE.set(key, { ts: Date.now(), src: got.src, list });
  scheduleKlineSave();
  return { list: list.slice(-want), src: got.src, cached: false, fetched: got.fetched, merged: incr };
}

// 成交额补全：本地历史库 / 腾讯 / 新浪源都不带回成交额，用均价法估算：
//   成交额 ≈ 成交量(手) × 100 × (开+高+低+收)/4，对个股日K与真实 VWAP 误差通常在 1~2%。
// 只对个股估算：指数的 OHLC 是「点数」而非股价，点数×量会得出天文数字；
// 指数/ETF 保持 0（前端显示 '--'）。东财源带回的是真实成交额，原样保留不覆盖。
function fillKlineAmount(list, secid) {
  if (!histCodeOf(secid)) return list;   // 指数/ETF/其他：跳过
  // 注意：返回浅拷贝而非原地改，估算值绝不能写进 KL_CACHE（缓存只存真实成交额）
  return list.map(b => (!b.amount && b.volume > 0 && b.open > 0)
    ? Object.assign({}, b, { amount: Math.round(b.volume * 100 * (b.open + b.high + b.low + b.close) / 4) })
    : b);
}

app.get('/api/kline', async (req, res) => {
  const { secid = '1.600519', klt = '101', lmt = '320' } = req.query;
  const code = secid.split('.')[1];
  // 日K本地库可给全历史（茅台等 8000+ 根），上限放宽到 12000；其余周期维持 2000
  const cap = klt === '101' ? 12000 : (['1', '5', '10', '15', '30', '60'].includes(klt) ? 6000 : 2000);
  const want = Math.max(20, Math.min(cap, +lmt || 320));
  // 候选 secid：原代码 + 北交所旧码换新码
  const candidates = [secid];
  if (secid.startsWith('0.') && /^[48]/.test(code)) candidates.push('0.920' + code.slice(3));
  for (const sid of candidates) {
    const migrated = sid !== secid;
    const pkey = `${sid}|${klt}|${want}`;
    try {
      // 同 key 并发合并：多个页面/重试同时要同一份数据时只打一次上游
      let p = KL_INFLIGHT.get(pkey);
      if (!p) {
        p = klineResolve(sid, klt, want).finally(() => KL_INFLIGHT.delete(pkey));
        KL_INFLIGHT.set(pkey, p);
      }
      const r = await p;
      return res.json({
        code: 0, symbol: sid.split('.')[1], name: '', list: fillKlineAmount(r.list, sid),
        source: r.src, cached: !!r.cached, fetched: r.fetched || 0, migrated
      });
    } catch (e) { /* 换下一个候选 */ }
  }
  res.json({ code: 1, msg: 'all kline sources failed', list: [] });
});

// 腾讯分时（备用源）：数据为累计量额，需换算均价与每分钟量
async function txTrends(secid) {
  const c = toTxSymbol(secid);
  const res = await fetch(`https://ifzq.gtimg.cn/appstock/app/minute/query?code=${c}`, { headers: UA, signal: AbortSignal.timeout(8000) });
  const j = await res.json();
  const d = j.data && j.data[c];
  const rows = d && d.data && d.data.data;
  if (!rows || !rows.length) throw new Error('tx trends empty');
  const rawDate = String(d.data.date || '');
  const date = /^\d{8}$/.test(rawDate) ? rawDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
    : /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '';
  const preClose = +(d.qt && d.qt[c] && d.qt[c][4]) || 0;
  let prevVol = 0, list = [];
  for (const s of rows) {
    const p = s.split(' ');
    const hhmm = p[0], price = +p[1], cumVol = +p[2];
    const vol = Math.max(cumVol - prevVol, 0);
    prevVol = cumVol;
    const hh = hhmm.slice(0, 2), mm = hhmm.slice(2, 4);
    const cumAmt = +p[3] || 0;
    list.push({
      time: date ? `${date} ${hh}:${mm}:00` : `${hh}:${mm}:00`,
      open: price, high: price, low: price, price,
      volume: vol, amount: vol * price * 100,
      avg: cumVol > 0 && cumAmt > 0 ? cumAmt / (cumVol * 100) : price
    });
  }
  return { preClose, list };
}

// 分时数据（当日 1 分钟）
// ===== 历史分时（任意历史日）=====
// 腾讯/新浪的历史分笔、历史分时接口都已下线或只保留当日，5 分钟线是唯一能回溯全历史的免费源。
// baostock 单次 query 约 50ms，但每次 login 要 2s+，因此用常驻子进程（只登录一次）。
const BS_WORKER = path.join(__dirname, 'bs_worker.py');
let bsProc = null, bsSeq = 0, bsReady = null;
const bsPending = new Map();      // id -> { resolve, reject, timer }
function bsKill() {
  const p = bsProc;
  bsProc = null; bsReady = null;
  for (const [, q] of bsPending) { clearTimeout(q.timer); q.reject(new Error('bs worker reset')); }
  bsPending.clear();
  try { if (p) p.kill(); } catch (e) { /* 已退出 */ }
}
function bsSpawn() {
  if (bsProc) return bsReady;
  bsReady = new Promise(resolve => {
    try {
      bsProc = require('child_process').spawn('python', [BS_WORKER], { cwd: __dirname, windowsHide: true });
    } catch (e) { bsProc = null; resolve(false); return; }
    let buf = '', settled = false;
    const done = ok => { if (!settled) { settled = true; resolve(ok); } };
    bsProc.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let o; try { o = JSON.parse(line); } catch (e) { continue; }
        if (o.ready !== undefined) { done(!!o.ready); continue; }
        const p = bsPending.get(o.id);
        if (p) { clearTimeout(p.timer); bsPending.delete(o.id); p.resolve(o); }
      }
    });
    bsProc.stderr.on('data', () => {});   // baostock 的打印全走 stderr，丢弃
    bsProc.on('exit', () => { bsProc = null; bsReady = null; });
    bsProc.on('error', () => { done(false); bsKill(); });
    // baostock login 通常 5~8s，弱网可能更久；超时后必须杀掉重置，
    // 否则 bsProc 非空 + bsReady 永远是 false，后续所有分时请求都会「进程未就绪」（曾踩）
    setTimeout(() => { if (!settled) { done(false); bsKill(); } }, 25000);
  });
  return bsReady;
}
async function bsMin5(sym, dateStr, timeout = 20000) {
  // 就绪失败（首次登录超时 / 子进程异常退出）时重置并重试一次，避免一次抖动长期不可用
  let ok = await bsSpawn();
  if (!ok) { bsKill(); await new Promise(r => setTimeout(r, 500)); ok = await bsSpawn(); }
  if (!ok) throw new Error('分时数据进程未就绪');
  const id = ++bsSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { bsPending.delete(id); reject(new Error('分时查询超时')); }, timeout);
    bsPending.set(id, { resolve, reject, timer });
    bsProc.stdin.write(JSON.stringify({ id, code: sym, date: dateStr }) + '\n');
  });
}
function minsOf(hhmm) {
  const t = +hhmm.slice(0, 2) * 60 + +hhmm.slice(2, 4);
  return t <= 690 ? t - 570 : 120 + (t - 780);    // 09:30 起算；13:00 → 120
}
const MIN_CACHE = new Map();
const MIN_CACHE_MAX = 600;

app.get('/api/minline', async (req, res) => {
  const raw = req.query.secid || '1.600519';
  const { date = '' } = req.query;
  // 兼容两种 secid 格式：'1.600519'（标准）与 '600519.SH'（带市场后缀，按代码规则还原市场前缀）
  let secid = raw;
  const mm = /^(\d{6})\.(SH|SZ|BJ)$/i.exec(raw);
  if (mm) {
    const c = mm[1], suf = mm[2].toUpperCase();
    const mk = suf === 'SH' && /^(60|68)/.test(c) ? '1' : '0';
    secid = `${mk}.${c}`;
  }
  const ymd = String(date).replace(/-/g, '');
  if (!/^\d{8}$/.test(ymd)) return res.json({ code: 1, msg: 'date 需为 YYYY-MM-DD', list: [] });
  const [mkt, code] = secid.split('.');
  if (/^(4|8|92)/.test(code)) return res.json({ code: 1, msg: '北交所历史分时暂无数据源', list: [] });
  const key = `${secid}|${ymd}`;
  const hit = MIN_CACHE.get(key);
  if (hit) return res.json(Object.assign({ code: 0, cached: true }, hit));

  const ymdDash = `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
  // 明确告知「无源」原因：免费分钟线最早只能回到 2020-01-02（baostock 实测边界），指数/北交所无历史分钟数据
  if (ymd < '20200102') return res.json({ code: 1, msg: `${ymdDash} 早于 2020-01-02：免费数据源（baostock）的分钟线最早只到 2020-01-02，该日无分时数据`, list: [] });
  if (!histCodeOf(secid)) return res.json({ code: 1, msg: '指数历史分时暂无数据源（仅个股支持）', list: [] });

  // 先看本地 1 分钟库（最近 2~3 个交易日，每日增量累积）——比 baostock 快且不依赖网络
  let bars = null, src = 'baostock5m';
  const lc = histCodeOf(secid);
  if (lc) {
    const h1 = minGet(lc, '1');
    if (h1 && h1.list.length) {
      const y = +ymd.slice(0, 4), mo = +ymd.slice(4, 6), dd = +ymd.slice(6, 8);
      const day = h1.list.filter((r) => {
        const d = new Date(r[0]);
        return d.getFullYear() === y && d.getMonth() + 1 === mo && d.getDate() === dd;
      });
      if (day.length >= 30) {
        bars = day.map((r) => {
          const d = new Date(r[0]);
          const hh = d.getHours(), mi = d.getMinutes();
          return {
            time: `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`,
            mins: hh * 60 + mi, open: r[1], close: r[2], high: r[3], low: r[4],
            volume: r[5], amount: 0,
          };
        });
        src = 'local1m';
      }
    }
  }

  if (!bars) {
    const sym = (mkt === '1' ? 'sh.' : 'sz.') + code;
    let r;
    try { r = await bsMin5(sym, ymdDash); }
    catch (e) { r = { ok: false, rows: [], msg: e.message }; }
    // 该日在本地日线库里确有日K（必为交易日）却拿不到分钟线
    // → 大概率是常驻 baostock 进程会话老化（静默返回空行）：杀掉重置后再试一次
    if ((!r.ok || !r.rows || !r.rows.length)) {
      const h = histGet(histCodeOf(secid));
      const ts = new Date(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)).getTime();
      const isTradingDay = !!(h && h.list.some(x => x[0] === ts));
      if (isTradingDay) {
        bsKill();
        try { r = await bsMin5(sym, ymdDash); }
        catch (e) { r = { ok: false, rows: [], msg: e.message }; }
      }
    }
    if (!r.ok) return res.json({ code: 1, msg: r.msg || '分时获取失败', list: [] });
    if (!r.rows || !r.rows.length) return res.json({ code: 1, msg: '该日无分时数据（停牌或未上市）', list: [] });
    bars = r.rows.map(a => ({
      time: a[1].slice(8, 10) + ':' + a[1].slice(10, 12),
      mins: minsOf(a[1].slice(8, 12)),
      open: +a[2], high: +a[3], low: +a[4], close: +a[5],
      volume: +a[6] / 100, amount: +a[7]        // 股→手
    }));
  }
  // 口径对齐：日K是前复权、分时源是不复权 → 用本地历史库该日收盘价算缩放系数，价格与日K连续
  let scale = 1, pre = 0;
  const h = histGet(histCodeOf(secid));
  if (h) {
    const ts = new Date(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)).getTime();
    let i = -1;
    for (let k = h.list.length - 1; k >= 0; k--) {
      if (h.list[k][0] === ts) { i = k; break; }
      if (h.list[k][0] < ts) break;
    }
    if (i >= 0) {
      const rawClose = bars[bars.length - 1].close;
      if (h.list[i][2] > 0 && rawClose > 0) scale = h.list[i][2] / rawClose;
      if (i > 0) pre = h.list[i - 1][2];
    }
  }
  let cumV = 0, cumA = 0;
  const list = bars.map(b => {
    cumV += b.volume;
    cumA += b.amount > 0 ? b.amount : b.close * b.volume * 100;   // 本地库无成交额字段，用收盘价×量估算
    return {
      time: b.time, mins: b.mins,
      price: +(b.close * scale).toFixed(3),
      avg: cumV > 0 ? +(cumA / (cumV * 100) * scale).toFixed(3) : +(b.close * scale).toFixed(3),
      volume: +b.volume.toFixed(0), amount: +b.amount.toFixed(0)
    };
  });
  const first = bars[0], last = bars[bars.length - 1];
  const data = {
    date: ymdDash, scale: +scale.toFixed(4),
    preClose: pre || +(first.open * scale).toFixed(3),
    open: +(first.open * scale).toFixed(3),
    high: +(Math.max(...bars.map(b => b.high)) * scale).toFixed(3),
    low: +(Math.min(...bars.map(b => b.low)) * scale).toFixed(3),
    close: +(last.close * scale).toFixed(3),
    vol: +cumV.toFixed(0), amt: +cumA.toFixed(0),
    list, src
  };
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
  if (ymd < today) {                 // 历史日数据不再变化才缓存；当日盘中会变，不缓存
    MIN_CACHE.set(key, data);
    if (MIN_CACHE.size > MIN_CACHE_MAX) MIN_CACHE.delete(MIN_CACHE.keys().next().value);
  }
  res.json(Object.assign({ code: 0 }, data));
});

app.get('/api/trends', async (req, res) => {
  const { secid = '1.600519' } = req.query;
  const sendTrends = payload => {
    const beijing = new Date(Date.now() + 8 * 3600000);
    const weekday = beijing.getUTCDay();
    const iso = beijing.toISOString();
    const clock = iso.slice(11, 16);
    if (weekday === 0 || weekday === 6 || clock >= '09:30') return res.json({ code: 0, ...payload });

    const today = iso.slice(0, 10);
    const list = payload.list.filter(({ time }) => {
      const point = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(time);
      if (!point) return false;
      const [, date, minute] = point;
      // 盘前供应商也可能返回标为 09:30 的报价，开盘前只采用有日期的竞价点。
      return date < today || (date === today && minute >= '09:15' && minute <= '09:25' && minute <= clock);
    });
    return res.json({ code: 0, ...payload, list, preOpen: true });
  };
  const path = `/api/qt/stock/trends2/get?secid=${secid}&iscr=0&fields1=f1,f2,f3,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58`;
  try {
    const j = await fetchPush2His(path);
    const d = j.data || {};
    const list = (d.trends || []).map(s => {
      const p = s.split(',');
      return { time: p[0], open: +p[1], price: +p[2], high: +p[3], low: +p[4], volume: +p[5], amount: +p[6], avg: +p[7] };
    });
    if (list.length) return sendTrends({ source: 'eastmoney', name: d.name, preClose: d.preClose, list });
    throw new Error('data empty');
  } catch (e) {
    try {
      const t = await txTrends(secid);
      sendTrends({ source: 'tencent', name: '', ...t });
    } catch (e2) { res.json({ code: 1, msg: e.message + ' / ' + e2.message, list: [] }); }
  }
});

// 数值字段的安全解析：腾讯行情部分字段在指数/停牌股上为空
function numOrNull(v) {
  if (v == null || String(v).trim() === '') return null;
  const n = +v;
  return Number.isFinite(n) ? n : null;
}
// 市值有效值判定（单位统一为「元」）
function capOk(v) { const n = +v; return Number.isFinite(n) && n > 0; }

// 实时摘要：东财 push2 不通时回退腾讯，保证头部总市值等字段始终有真实数据
app.get('/api/quote', async (req, res) => {
  const { secid = '1.600519' } = req.query;
  const path = `/api/qt/stock/get?ut=${UT}&secid=${secid}&invt=2&fltt=2&fields=f43,f44,f45,f46,f47,f48,f50,f58,f60,f62,f116,f117,f162,f168,f169,f170,f171`;
  try {
    const j = await fetchPush2(path);
    if (!j.data || j.data.f43 == null) throw new Error('data empty');
    await fillQuoteCaps(secid, j.data);
    return res.json({ code: 0, data: j.data });
  } catch (e) {
    try {
      const t = await fetchTencent([toTxSymbol(secid)]);
      const d = t[secid.split('.')[1]];
      if (!d) throw new Error('tx data empty');
      res.json({
        code: 0, source: 'tencent', data: {
          f43: d.price, f44: d.high, f45: d.low, f46: d.open, f47: d.volume, f48: d.amount,
          f50: d.volRatio, f58: d.name, f60: d.preClose, f116: d.totalCap, f117: d.floatCap,
          f162: d.pe, f168: d.turnover, f169: d.chg, f170: d.pct, f171: d.amplitude
        }
      });
    } catch (e2) { res.json({ code: 1, msg: e.message + ' / ' + e2.message }); }
  }
});

// secid → 腾讯行情代码：1.600519 → sh600519
function toTxSymbol(secid) {
  const [mkt, code] = secid.split('.');
  if (mkt === '1') return 'sh' + code;
  if (/^(4|8|92)/.test(code)) return 'bj' + code; // 北交所：4/8 开头旧码、92 开头新码
  return 'sz' + code;
}

// 腾讯行情（GBK 编码，稳定备用源）
async function fetchTencent(symbols, includeQuoteTime = false) {
  const url = `https://qt.gtimg.cn/q=${symbols.join(',')}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error('tx upstream ' + res.status);
  const buf = await res.arrayBuffer();
  const text = new TextDecoder('gbk').decode(buf);
  const map = {};
  for (const m of text.matchAll(/v_(?:sh|sz|bj)(\d+)="([^"]*)"/g)) {
    const f = m[2].split('~');
    if (f.length < 46) continue;
    const quoteTimeRaw = String(f[30] || '');
    const quoteTime = /^\d{14}$/.test(quoteTimeRaw)
      ? Date.UTC(+quoteTimeRaw.slice(0, 4), +quoteTimeRaw.slice(4, 6) - 1, +quoteTimeRaw.slice(6, 8),
        +quoteTimeRaw.slice(8, 10) - 8, +quoteTimeRaw.slice(10, 12), +quoteTimeRaw.slice(12, 14))
      : 0;
    map[m[1]] = {
      name: f[1], price: +f[3], preClose: +f[4], open: +f[5], volume: +f[6],
      ...(includeQuoteTime ? { quoteTime } : {}),
      inner: +f[8], outer: +f[7], // 腾讯：f[8]=内盘(主动卖) f[7]=外盘(主动买)，单位股
      // 买1..买5: f[9..18]；卖1..卖5: f[19..28]
      bids: [[f[9], f[10]], [f[11], f[12]], [f[13], f[14]], [f[15], f[16]], [f[17], f[18]]],
      asks: [[f[19], f[20]], [f[21], f[22]], [f[23], f[24]], [f[25], f[26]], [f[27], f[28]]],
      chg: +f[31], pct: +f[32], high: +f[33], low: +f[34],
      amount: +f[37] * 1e4, turnover: +f[38], amplitude: +f[43],
      // 腾讯 f44/f45 单位为「亿元」，统一换算成元；f39=市盈率、f46=市净率、f49=量比
      floatCap: (numOrNull(f[44]) || 0) * 1e8 || null,
      totalCap: (numOrNull(f[45]) || 0) * 1e8 || null,
      pe: numOrNull(f[39]), pb: numOrNull(f[46]), volRatio: numOrNull(f[49])
    };
  }
  return map;
}

// stock/get 的 f116=总市值、f117=流通市值（单位：元）；f20 是「买一量(手)」，不是市值！
// clist/ulist 里 f20/f21 才是总市值/流通市值，两个接口字段含义不同，切勿混用。
// 主源偶发只返回五档而缺市值时，用腾讯行情补齐，避免前端显示买一量或 '--'。
async function fillQuoteCaps(secid, d) {
  if (!d || (capOk(d.f116) && capOk(d.f117))) return d;
  try {
    const t = await fetchTencent([toTxSymbol(secid)]);
    const q = t[secid.split('.')[1]];
    if (q) {
      if (!capOk(d.f116) && capOk(q.totalCap)) d.f116 = q.totalCap;
      if (!capOk(d.f117) && capOk(q.floatCap)) d.f117 = q.floatCap;
    }
  } catch (e) { /* 补不齐则保持原值，前端显示 -- */ }
  return d;
}

// 五档买卖盘：优先东财，失败时回退腾讯
app.get('/api/orderbook', async (req, res) => {
  const { secid = '1.600519' } = req.query;
  const path = `/api/qt/stock/get?ut=${UT}&secid=${secid}&invt=2&fltt=2&fields=f43,f58,f60,f116,f117,f168,f169,f170,f171,f11,f12,f13,f14,f15,f16,f17,f18,f19,f20,f31,f32,f33,f34,f35,f36,f37,f38,f39,f40`;
  try {
    const j = await fetchPush2(path);
    if (j.data && j.data.f43 != null) {
      await fillQuoteCaps(secid, j.data);   // 缺市值时补腾讯，避免下游把 f20 当市值
      return res.json({ code: 0, data: j.data });
    }
    throw new Error('data empty');
  } catch (e) {
    try {
      const t = await fetchTencent([toTxSymbol(secid)]);
      const d = t[secid.split('.')[1]];
      if (!d) throw new Error('tx data empty');
      // 归一化为东财字段结构：f116/f117 是市值，f20 仍是买一量（前端五档用）
      res.json({
        code: 0, source: 'tencent', data: {
          f43: d.price, f58: d.name, f60: d.preClose, f116: d.totalCap, f117: d.floatCap,
          f168: d.turnover, f169: d.chg, f170: d.pct, f171: d.amplitude,
          f19: d.bids[0][0], f20: d.bids[0][1], f17: d.bids[1][0], f18: d.bids[1][1],
          f15: d.bids[2][0], f16: d.bids[2][1], f13: d.bids[3][0], f14: d.bids[3][1],
          f11: d.bids[4][0], f12: d.bids[4][1],
          f39: d.asks[0][0], f40: d.asks[0][1], f37: d.asks[1][0], f38: d.asks[1][1],
          f35: d.asks[2][0], f36: d.asks[2][1], f33: d.asks[3][0], f34: d.asks[3][1],
          f31: d.asks[4][0], f32: d.asks[4][1]
        }
      });
    } catch (e2) { res.json({ code: 1, msg: e.message + ' / ' + e2.message }); }
  }
});

// 腾讯排行榜（备用源）：返回东财字段结构
const TX_SORT = { f3: 'PriceRatio', f6: 'Turnover', f10: 'VolumeRatio' };

// 腾讯榜单不支持市场筛选：按东财 fs 语法生成代码前缀过滤器（多个分组取并集）
const TX_SCOPE_RULES = {
  'm:1+t:2': s => /^60/.test(s.f12),            // 沪市主板
  'm:1+t:23': s => /^68[89]/.test(s.f12),       // 科创板
  'm:0+t:6': s => /^(000|001|002|003)/.test(s.f12), // 深市主板
  'm:0+t:80': s => /^30/.test(s.f12),           // 创业板
  'm:0+t:81+s:2048': s => /^(4|8|92)/.test(s.f12)   // 北交所
};
function makeScopeFilter(fs) {
  const rules = String(fs || '').split(',').map(x => TX_SCOPE_RULES[x.trim()]).filter(Boolean);
  if (!rules.length) return () => true;
  return s => rules.some(r => r(s));
}
// 新浪分市场节点：科创板/创业板有独立节点，沪深合并时用 sh_a/sz_a
function sinaNodesFor(fs) {
  const parts = String(fs || '').split(',').map(x => x.trim()).filter(Boolean);
  if (parts.some(p => p.includes('t:81'))) return [];    // 新浪无北交所节点
  const exact = { 'm:1+t:23': 'kcb', 'm:0+t:80': 'cyb' };
  if (parts.length === 1 && exact[parts[0]]) return [exact[parts[0]]];
  const nodes = new Set();
  if (parts.some(p => p === 'm:1+t:2' || p === 'm:1+t:23')) nodes.add('sh_a');
  if (parts.some(p => p === 'm:0+t:6' || p === 'm:0+t:80')) nodes.add('sz_a');
  return [...nodes];
}
const SINA_SORT = { f3: 'changepercent', f6: 'amount', f8: 'turnoverratio', f10: 'changepercent' };
const SINA_FIELD = { f3: 'f3', f6: 'f6', f8: 'f8', f10: 'f10' };
function sortByFid(fid) {
  const k = SINA_FIELD[fid] || 'f3';
  return (a, b) => (parseFloat(b[k]) || 0) - (parseFloat(a[k]) || 0);
}
async function txRank(sortType, offset, count, po = '1') {
  const direction = String(po) === '0' ? 'up' : 'down';
  const url = `https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList?board_code=aStock&sort_type=${sortType}&direct=${direction}&offset=${offset}&count=${count}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
  const j = await res.json();
  const rows = (j.data && j.data.rank_list) || [];
  return rows.map(r => ({
    f2: +r.zxj, f3: +r.zdf, f5: +r.volume, f6: (+r.turnover || 0) * 1e4,
    f8: +r.hsl, f10: +r.lb,
    f12: r.code.slice(2), f13: r.code.startsWith('sh') ? 1 : 0, f14: r.name,
    f15: 0, f16: 0, f17: 0, f18: 0,
    f20: (+r.zsz || 0) * 1e8, f21: (+r.ltsz || 0) * 1e8,
    f104: '-', f105: '-', f128: '-',
    f124: Math.floor(Date.now() / 1000)   // 数据时点（骨架新鲜度判断用）
  }));
}

// 新浪板块（备用源）：kind 'hy'=行业 'gn'=概念
// 新浪原始板块代码形如 new_blhy（行业）/ gn_hwqc（概念），对外统一显示为 xl_ 前缀，映射表用于还原真实 node
const SINA_NODE = new Map(); // xl_xxx → new_xxx / gn_xxx
function sinaBoardCode(raw) {
  const short = raw.replace(/^(new|gn)_/, '');
  const code = 'xl_' + short;
  SINA_NODE.set(code, SINA_NODE.get(code) || raw);
  return code;
}
function resolveSinaNode(code) {
  if (!code.startsWith('xl_')) return code;           // 兼容旧码 new_/gn_ 直传
  const hit = SINA_NODE.get(code);
  if (hit) return hit;
  const rest = code.slice(3);
  return 'new_' + rest;                                // 冷启动无缓存时先按行业猜，失败后自动换 gn_
}
function parseSinaText(text) {
  const m = text.match(/= (\{[\s\S]*\});?\s*$/);
  if (!m) throw new Error('sina empty');
  const obj = JSON.parse(m[1]);
  // 字段: 代码,名称,家数,均价,涨跌,涨跌幅%,成交量,成交额,领涨股代码,领涨股价,领涨股涨幅,领涨股涨跌,领涨股名
  return Object.values(obj).map(v => {
    const f = v.split(',');
    return { f12: sinaBoardCode(f[0]), f14: f[1], f3: +f[5], f6: +f[7], f104: null, f105: null, f128: f[12] || '-', fTotal: +f[2] || null, f13: 9 };
  }).filter(b => b.f14).sort((a, b) => b.f3 - a.f3);
}
async function fetchSinaBoards(kind) {
  const url = kind === 'hy'
    ? 'https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php'
    : 'https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php?param=class';
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('sina ' + res.status);
  const list = parseSinaText(new TextDecoder('gbk').decode(await res.arrayBuffer()));
  if (!list.length) throw new Error('sina empty');
  return list;
}
// 新浪板块“家数”(板块成分股总数) 按板块名缓存 1h：用于补齐东财不返回的“平盘家数”所需的基数。
// 东财板块列表只给 涨家数(f104)/跌家数(f105)，不给平盘与总数；平盘 = 总家数 − 涨 − 跌。
const SINA_TOTALS = { map: new Map(), ts: 0 };
async function sinaBoardTotals() {
  if (SINA_TOTALS.ts && Date.now() - SINA_TOTALS.ts < 3600e3) return SINA_TOTALS.map;
  const m = new Map();
  for (const kind of ['hy', 'gn']) {
    try {
      const list = await fetchSinaBoards(kind);
      list.forEach(b => { if (b.fTotal != null && b.f14) m.set(b.f14, b.fTotal); });
    } catch (e) { /* 单个分类失败不影响另一个 */ }
  }
  SINA_TOTALS.map = m; SINA_TOTALS.ts = Date.now();
  return m;
}
// 为东财板块列表补齐 fTotal(总家数) 与 fFlat(平盘家数 = 总 − 涨 − 跌)
// 优先用东财 f134(板块成分股总数)，比新浪板块家数更准、更独立；f134 缺失时回退新浪家数。
async function enrichBoardTotals(diff) {
  const totals = await sinaBoardTotals();
  diff.forEach(b => {
    if (!b || !b.f14) return;
    const total = (b.f134 != null && b.f134 > 0) ? b.f134 : (totals.get(b.f14) || null);
    if (total != null && total > 0) {
      b.fTotal = total;
      b.fFlat = (b.f104 != null && b.f105 != null) ? Math.max(total - b.f104 - b.f105, 0) : null;
    }
  });
}
// 新浪板块涨跌家数兜底：东财板块接口不可用时，从新浪拉每个板块的成分股，统计 涨/跌/平 家数。
// 按板块名缓存 5 分钟（成分股相对稳定），只在东财回落时触发，避免正常路径增加负担。
const SINA_BREADTH = { map: new Map() };
async function sinaBoardBreadth(list) {
  const now = Date.now();
  const need = list.filter(b => b && b.f14 && b.f12 && !(SINA_BREADTH.map.get(b.f14) && now - SINA_BREADTH.map.get(b.f14).ts < 300000));
  if (need.length) {
    await Promise.all(need.map(async b => {
      const node = SINA_NODE.get(b.f12);
      if (!node) return;
      try {
        // 分页拉全部成分股（每页 80，最多 40 页），按涨跌幅计数
        let up = 0, down = 0, flat = 0, fetched = 0;
        for (let page = 1; page <= 40; page++) {
          const rows = await fetchSinaNode(node, page, 'changepercent', 80, '1');
          if (!rows.length) break;
          rows.forEach(s => { const p = parseFloat(s.f3); if (p > 0) up++; else if (p < 0) down++; else flat++; });
          fetched += rows.length;
          if (rows.length < 80) break;
        }
        SINA_BREADTH.map.set(b.f14, { up, down, flat, total: fetched, ts: now });
      } catch (e) { /* 单个板块失败忽略 */ }
    }));
  }
  list.forEach(b => {
    const c = SINA_BREADTH.map.get(b.f14);
    if (c) { b.f104 = c.up; b.f105 = c.down; b.fFlat = c.flat; b.fTotal = c.total; }
  });
}
// 通用本地排序：按 fid 字段，po=1 降序（默认）/ 0 升序；代码、名称走字符串比较
function sortLocal(list, fid, po) {
  const desc = String(po) !== '0';
  return list.slice().sort((a, b) => {
    let x = a[fid], y = b[fid];
    if (fid === 'f12' || fid === 'f14' || fid === 'f128') {
      x = String(x == null ? '' : x); y = String(y == null ? '' : y);
      return desc ? y.localeCompare(x, 'zh') : x.localeCompare(y, 'zh');
    }
    x = parseFloat(x); y = parseFloat(y);
    if (isNaN(x)) x = -Infinity;
    if (isNaN(y)) y = -Infinity;
    return desc ? y - x : x - y;
  });
}

// 新浪板块成分股 / 分市场榜单
async function fetchSinaNode(node, pn, sort, num, asc) {
  const s = sort || 'changepercent';
  const n = Math.min(num || 80, 100);
  const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${pn}&num=${n}&sort=${s}&asc=${asc === '0' ? 1 : 0}&node=${node}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('sina ' + res.status);
  const text = await res.text();
  const rows = JSON.parse(text.trim());
  if (!rows || !rows.length) throw new Error('sina node empty');
  return rows.map(r => ({
    f2: +r.trade, f3: wlxNum(r.changepercent), f5: +r.volume, f6: wlxNum(r.amount),
    f8: wlxNum(r.turnoverratio), f10: '-', f12: r.code, f13: r.symbol.startsWith('sh') ? 1 : 0,
    f14: r.name, f20: (+r.mktcap || 0) * 1e4, f104: '-', f105: '-', f128: '-'
  }));
}

async function fetchSinaRanks(fs, fid, po) {
  const matchesScope = makeScopeFilter(fs);
  const batches = await Promise.all(sinaNodesFor(fs).map(async node => {
    const candidates = new Map();
    const size = 100;
    for (let page = 1; page <= 4; page++) {
      const rows = await fetchSinaNode(node, page, SINA_SORT[fid], size, po).catch(() => []);
      const previous = candidates.size;
      for (const row of rows) candidates.set(row.f13 + '.' + row.f12, row);
      if (rows.length < size || candidates.size === previous) break;
    }
    return [...candidates.values()];
  }));
  return dropDelisted(batches.flat()).filter(row => matchesScope(row) && wlxNum(row[fid]) !== null);
}

// ===== 北交所榜单：雪球（东财 clist 不可用时的独立数据源）=====
// 雪球需要 cookie 才能调接口：先访问首页拿 xq_a_token，缓存 1 小时
const XQ = { jar: '', ts: 0 };
async function xqCookie() {
  if (XQ.jar && Date.now() - XQ.ts < 3600e3) return XQ.jar;
  const r = await fetch('https://xueqiu.com/', { headers: { 'User-Agent': UA['User-Agent'] }, signal: AbortSignal.timeout(8000) });
  const setc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  XQ.jar = setc.map(c => c.split(';')[0]).join('; ');
  XQ.ts = Date.now();
  if (!XQ.jar) throw new Error('xueqiu cookie empty');
  return XQ.jar;
}
// fid → 雪球排序字段；量比为空时用涨幅序兜底
const XQ_ORDER = { f3: 'percent', f6: 'amount', f8: 'turnover_rate', f10: 'volume_ratio' };
async function fetchXqBj(fid, pn, pz, dir) {
  const jar = await xqCookie();
  const ob = XQ_ORDER[fid] || 'percent';
  const url = `https://stock.xueqiu.com/v5/stock/screener/quote/list.json?page=${pn}&size=${pz}&order=${dir === '0' ? 'asc' : 'desc'}&order_by=${ob}&market=CN&type=bj`;
  const r = await fetch(url, { headers: { 'User-Agent': UA['User-Agent'], Cookie: jar, Referer: 'https://xueqiu.com/' }, signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  if (!j.data || !j.data.list) throw new Error('xueqiu ' + (j.error_code || 'empty'));
  return j.data.list.map(s => ({
    f2: s.current, f3: s.percent, f5: s.volume, f6: s.amount,
    f8: s.turnover_rate, f10: s.volume_ratio == null ? '-' : s.volume_ratio,
    f12: (s.symbol || '').slice(2), f13: 0, f14: s.name,
    f20: s.market_capital, f104: '-', f105: '-', f128: '-',
    f124: Math.floor(Date.now() / 1000)
  })).filter(s => /^\d{6}$/.test(s.f12));
}
async function xqBjRank(fid, pn, pz, dir) {
  try {
    return await fetchXqBj(fid, pn, pz, dir);
  } catch (e) {
    XQ.jar = ''; XQ.ts = 0;               // cookie 可能过期，强刷一次
    return await fetchXqBj(fid, pn, pz, dir);
  }
}

const { createEquityUniverse, normalizeListedEquity } = require('./modules/equity-universe');
async function fetchSinaNodeCount(node) {
  const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeStockCount?node=${node}`;
  const response = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('新浪数量接口 HTTP ' + response.status);
  const reported = Number((await response.text()).trim().replace(/^\"|\"$/g, ''));
  if (!Number.isSafeInteger(reported) || reported < 1) throw new Error('新浪报告数量无效');
  return reported;
}

async function fetchXueqiuUniversePage(pageNumber, pageSize) {
  const jar = await xqCookie();
  const url = `https://stock.xueqiu.com/v5/stock/screener/quote/list.json?page=${pageNumber}&size=${pageSize}&order=asc&order_by=symbol&market=CN&type=bj`;
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': UA['User-Agent'], Cookie: jar, Referer: 'https://xueqiu.com/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('雪球 HTTP ' + response.status);
    const json = await response.json();
    if (!json.data || !Array.isArray(json.data.list)) throw new Error('雪球分页响应无效');
    const reported = Number(json.data.count);
    if (!Number.isSafeInteger(reported) || reported < 1) throw new Error('雪球报告数量无效');
    return { reported, rows: json.data.list };
  } catch (error) {
    XQ.jar = '';
    XQ.ts = 0;
    throw error;
  }
}

const EQUITY_UNIVERSE_FILE = path.join(CACHE_DIR, '.equity-universe.json');
const equityUniverse = createEquityUniverse({
  cacheFile: EQUITY_UNIVERSE_FILE,
  providers: [
    {
      name: 'sina-sh', market: 'SH', pageSize: 80,
      count: () => fetchSinaNodeCount('sh_a'),
      fetchPage: (pageNumber, pageSize) => fetchSinaNode('sh_a', pageNumber, 'symbol', pageSize, '0'),
      normalize: row => normalizeListedEquity({ market: 'SH', code: row.f12, name: row.f14, source: 'sina-sh' }),
    },
    {
      name: 'sina-sz', market: 'SZ', pageSize: 80,
      count: () => fetchSinaNodeCount('sz_a'),
      fetchPage: (pageNumber, pageSize) => fetchSinaNode('sz_a', pageNumber, 'symbol', pageSize, '0'),
      normalize: row => normalizeListedEquity({ market: 'SZ', code: row.f12, name: row.f14, source: 'sina-sz' }),
    },
    {
      name: 'xueqiu-bj', market: 'BJ', pageSize: 100,
      count: async () => (await fetchXueqiuUniversePage(1, 1)).reported,
      fetchPage: fetchXueqiuUniversePage,
      normalize: row => normalizeListedEquity({
        market: 'BJ', code: String(row.symbol || '').replace(/^BJ/i, ''), name: row.name, source: 'xueqiu-bj',
      }),
    },
  ],
});

app.get('/api/equity-universe/status', (req, res) => {
  res.json(equityUniverse.status());
});

// ===== 列表骨架缓存：东财成功拉到的个股列表行按 fs 累积并落盘；东财限流时直接用骨架出全量列表 =====
// 骨架行的行情字段是快照值，但前端全A股表格的行情/名称由 /api/watchlist-ex 实时补（东财失败走腾讯兜底），
// 所以骨架只需要保证「代码/市场/名称」齐全 + f2 非 '-'（前端过滤停牌用）。
const LIST_SKELETON = new Map();   // fs -> { rows: Map(f12 -> row), total, ts }
const SKELETON_FILE = path.join(CACHE_DIR, '.list-skeleton.json');
let skeletonSaveTimer = null;

// ===== 摘牌股判定（全站统一）=====
// 两种死股必须剔除：
// ① 名称带「退」或 PT 前缀——退市整理板（如「退市锦港」0.63 元、「PT南洋」1.5 元）仍有真实报价，
//    「现价为 0」这条规则永远抓不住它们，只能在名称上判定；
// ② 完全没有任何报价（f2 为 '-'/null/0）——摘牌、未上市新股、换股代码（如上药转换、傲拓科技）。
// ③ 名单制——历史上被合并/换股/退市的股票（武钢股份、招商地产、海通证券、中国重工…），
//    名称不带「退」且数据源仍给旧价格，只能靠「末根日K距今 > 90 天」扫出，固化进 .dead-stocks.json 名单。
// 注意 ST / *ST 仍在正常交易（如 *ST易联、ST星源之外的活跃 ST），不能误杀。
function isDelisted(s) {
  if (!s) return false;
  const name = String(s.f14 != null ? s.f14 : (s.name || ''));
  if (/退/.test(name)) return true;                 // 退市锦港 / 国华退 / 天龙退
  if (/^PT/i.test(name)) return true;               // PT南洋 / PT粤金曼（老退市整理股）
  // 无报价：正常交易的股票哪怕停牌也会给出最后收盘价，所以「连价格都没有」= 不在交易体系内
  const p = s.f2 != null && s.f2 !== '' ? Number(s.f2) : NaN;
  if (!isFinite(p) || p <= 0) return true;
  if (s.f12 && DEAD_STOCKS.has(String(s.f12))) return true;   // 摘牌名单（末根K线 > 90 天）
  return false;
}
const DEAD_STOCKS = new Map();    // code -> { name, lastBar }（.dead-stocks.json）
try {
  for (const [c, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(__dirname, '.dead-stocks.json'), 'utf8'))))
    DEAD_STOCKS.set(String(c), v || {});
  if (DEAD_STOCKS.size) console.log(`[dead-stocks] 摘牌屏蔽名单 ${DEAD_STOCKS.size} 只`);
} catch (e) { /* 无名单文件 */ }
const dropDelisted = arr => (Array.isArray(arr) ? arr.filter(s => !isDelisted(s)) : arr);

function listedEquityMarket(stock) {
  const code = String(stock && stock.f12 || '');
  if (!/^\d{6}$/.test(code)) return null;
  if (/^(60|68)/.test(code) && Number(stock.f13) === 1) return 'SH';
  if (/^(00|30)/.test(code) && Number(stock.f13) === 0) return 'SZ';
  if (/^(?:[48]\d{5}|92\d{4})$/.test(code) && Number(stock.f13) === 0) return 'BJ';
  return null;
}

function withListingStatus(stock) {
  return { ...stock, market: listedEquityMarket(stock), status: 'active' };
}

// ===== 全A股整页快照：午盘休市(11:30:30)/尾盘休市(15:30:30)各预热一次 =====
// 行情报价整页（5700+ 只 × 全字段）平时要 100+ 次分批请求才能拉完；
// 定时把整表数据预构建成一份快照（.qb-snapshot.json），前端一次请求即可秒开全页。
// 休市期间数据不变：15:30 的收盘快照一直用到下一交易日 11:30，午盘快照覆盖下午盘。
const QB_SNAP_FILE = path.join(CACHE_DIR, '.qb-snapshot.json');
let qbSnapParsed = null;         // { mtime, data }——按文件 mtime 缓存解析结果，避免每次请求重读 20MB
let qbSnapBuilding = false;
const QB_FS_ALL = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048';
const QB_PAGE_SIZE = 100;

function qbSelfGet(p) {
  const { address, port, family } = server.address();
  const loopback = address === '::' ? '::1' : address === '0.0.0.0' ? '127.0.0.1' : address;
  const host = family === 'IPv6' ? '[' + loopback + ']' : loopback;
  return fetch('http://' + host + ':' + port + p, { signal: AbortSignal.timeout(40000) }).then(r => r.json());
}
// 快照是否新鲜：以「最近一个交易日的 09:15」为锚点——当日 09:15 之后构建的快照
// 当天全天有效（午盘快照覆盖下午盘、收盘快照覆盖夜间/次日早盘前）；周末回溯到上周五。
function qbSnapFresh(ts) {
  const now = new Date();
  const anchor = new Date(now); anchor.setHours(9, 15, 0, 0);
  const wd = now.getDay();
  if (wd === 0) anchor.setDate(anchor.getDate() - 2);          // 周日 → 上周五 09:15
  else if (wd === 6) anchor.setDate(anchor.getDate() - 1);     // 周六 → 上周五 09:15
  else if (now < anchor) anchor.setDate(anchor.getDate() - 1); // 工作日 09:15 前 → 昨日 09:15
  return ts >= anchor.getTime();
}

function writeQuoteSnapshot(snapshot) {
  const tmp = QB_SNAP_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(snapshot));
  fs.renameSync(tmp, QB_SNAP_FILE);
  qbSnapParsed = null;
}

function eastmoneyQuoteTime(rows) {
  const now = Date.now();
  return rows.reduce((latest, row) => {
    const time = Number(row.f124) * 1000;
    return time > latest && time <= now + 60000 ? time : latest;
  }, 0);
}

async function buildQbSnapshot(reason) {
  if (qbSnapBuilding) return;
  qbSnapBuilding = true;
  const t0 = Date.now();
  try {
    // ① 全量名单：优先东财分页，故障时使用同一份已校验的公开来源快照。
    const basicRows = new Map();
    let source;
    let listed;
    let complete = false;
    let dataTs = 0;
    let universeVersion = null;
    let membershipCoverage = 'partial';
    for (let page = 1; page <= 100; page++) {
      const versionQuery = universeVersion ? '&uv=' + encodeURIComponent(universeVersion) : '';
      const j = await qbSelfGet('/api/list?fs=' + encodeURIComponent(QB_FS_ALL)
        + '&fid=f12&po=0&pz=' + QB_PAGE_SIZE + '&pn=' + page + versionQuery);
      if (j.code !== 0 || !j.pagination || (source && (source !== j.pagination.source || listed !== Number(j.total))) ||
          (universeVersion && j.pagination.version !== universeVersion)) break;
      source = j.pagination.source;
      listed = Number(j.total);
      if (!Number.isSafeInteger(listed) || listed < 1) break;
      if (j.pagination.version) universeVersion = j.pagination.version;
      membershipCoverage = j.membershipCoverage || (j.pagination.complete ? 'provider-complete' : 'partial');
      if (source === 'eastmoney') dataTs = Math.max(dataTs, eastmoneyQuoteTime(j.list));
      for (const stock of j.list) {
        const secid = (stock.f13 === 1 ? '1.' : '0.') + stock.f12;
        if (basicRows.has(secid)) throw new Error('名单分页存在重复证券 ' + secid);
        basicRows.set(secid, {
          code: stock.f12,
          name: stock.f14,
          market: stock.market || listedEquityMarket(stock),
          status: stock.status || 'active',
          source: stock.source || source,
          price: stock.f2 == null || stock.f2 === '-' ? null : stock.f2,
          pct: stock.f3 == null || stock.f3 === '-' ? null : stock.f3,
        });
      }
      if (j.pagination.nextPage == null) {
        complete = j.pagination.complete === true;
        break;
      }
    }
    if (!complete || !basicRows.size || basicRows.size !== listed) {
      throw new Error('名单覆盖未确认，已读取 ' + basicRows.size + '/' + listed + ' 只');
    }
    if (universeVersion && !equityUniverse.list({ offset: 0, limit: 1, version: universeVersion }).snapshot) {
      throw new Error('构建期间证券名单版本已失效');
    }
    const secids = [...basicRows.keys()];
    const capturedAt = Date.now();
    const universeCapturedAt = universeVersion || new Date(capturedAt).toISOString();
    // ② 分批补充全字段行情，名单行先保留，单批报价失败只降低行情覆盖率。
    const chunks = [];
    for (let i = 0; i < secids.length; i += 50) chunks.push(secids.slice(i, i + 50));
    const rows = {};
    const quoteSources = new Set();
    let failBatches = 0;
    await mapLimit(chunks, 3, async (ch, ci) => {
      for (let a = 0; a < 3; a++) {
        try {
          const j = await qbSelfGet('/api/watchlist-ex?secids=' + ch.join(','));
          if (j.code === 0 && j.map && Object.keys(j.map).length) {
            Object.assign(rows, j.map);
            if (Array.isArray(j.quoteSources)) j.quoteSources.forEach(name => quoteSources.add(name));
            else quoteSources.add('watchlist-ex');
            break;
          }
        } catch (e) { /* 重试 */ }
        await new Promise(r => setTimeout(r, 1000 * (a + 1)));   // 1s/2s/3s 退避
        if (a === 2) failBatches++;
      }
      await new Promise(r => setTimeout(r, 300));               // 批间小间歇，减轻上游压力
      if ((ci + 1) % 20 === 0) console.log(`[qb-snapshot] 进度 ${ci + 1}/${chunks.length} 批，已取 ${Object.keys(rows).length} 行`);
    });
    // 扩展字段缺失时保留名单和基础字段，行情为空不影响证券成员关系。
    const mergedRows = {};
    for (const id of secids) {
      const fields = Object.entries(rows[id] || {}).filter(([, value]) => value != null && value !== '-');
      mergedRows[id] = { ...basicRows.get(id), ...Object.fromEntries(fields) };
    }
    const latestMembershipCoverage = source === 'sina+xueqiu'
      ? equityUniverse.status().membershipCoverage
      : 'provider-complete';
    const available = Object.values(mergedRows).filter(row => Number(row.price) > 0).length;
    writeQuoteSnapshot({
      ts: capturedAt,
      dataTs: dataTs || null,
      quoteTime: dataTs ? new Date(dataTs).toISOString() : null,
      universeCapturedAt,
      membershipCoverage: latestMembershipCoverage,
      universeComplete: true,
      quoteCoverage: {
        available,
        total: secids.length,
        quoteTime: dataTs ? new Date(dataTs).toISOString() : null,
        sources: { membership: source, quotes: [...quoteSources].sort() },
      },
      total: secids.length,
      listed,
      source,
      complete: true,
      secids,
      rows: mergedRows,
    });
    console.log(`[qb-snapshot] 整页快照预热完成 ${secids.length}/${listed} 只 / ${Math.round((Date.now() - t0) / 1000)}s（失败批 ${failBatches}）${reason ? ' - ' + reason : ''}`);
  } catch (e) {
    console.log('[qb-snapshot] 预热失败:', e.message, reason ? '(' + reason + ')' : '');
  } finally { qbSnapBuilding = false; }
}
function readQuoteSnapshot() {
  const st = fs.statSync(QB_SNAP_FILE);
  if (!qbSnapParsed || qbSnapParsed.mtime !== st.mtimeMs) {
    qbSnapParsed = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(QB_SNAP_FILE, 'utf8')) };
  }
  return qbSnapParsed.data;
}
app.get('/api/qb-snapshot', (req, res) => {
  if (req.query.build != null) {                        // 手动触发后台重建
    buildQbSnapshot('手动触发').catch(() => {});
    return res.json({ code: 0, building: qbSnapBuilding });
  }
  try {
    const d = readQuoteSnapshot();
    const available = Object.values(d.rows || {}).filter(row => Number(row.price) > 0).length;
    return res.json({ code: 0, ts: d.ts, fresh: qbSnapFresh(d.ts), total: d.total, secids: d.secids, rows: d.rows,
      listed: d.listed, source: d.source, complete: d.complete === true,
      membershipCoverage: d.membershipCoverage || (d.complete === true ? 'provider-complete' : 'partial'),
      universeComplete: d.universeComplete === true || (d.universeComplete == null && d.complete === true),
      universeCapturedAt: d.universeCapturedAt || null,
      quoteTime: d.quoteTime || (d.dataTs ? new Date(d.dataTs).toISOString() : null),
      quoteCoverage: d.quoteCoverage || {
        available, total: d.total || 0,
        quoteTime: d.quoteTime || (d.dataTs ? new Date(d.dataTs).toISOString() : null),
        sources: { membership: d.source || 'cached', quotes: [] },
      } });
  } catch (e) {
    buildQbSnapshot('前端请求触发（尚无快照）').catch(() => {});
    return res.json({ code: 1, msg: '暂无快照，后台预热中' });
  }
});
// 定时预热：交易日（周一~周五；节假日多拉一次无妨）午盘休市 11:30:30、尾盘休市 15:30:30 各一次
const qbSnapFlags = new Set();
function refreshQuoteSnapshots() {
  const d = new Date();
  if (d.getDay() < 1 || d.getDay() > 5) return;
  const key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  if (secs >= 11 * 3600 + 30 * 60 + 30 && !qbSnapFlags.has('noon' + key)) { qbSnapFlags.add('noon' + key); buildQbSnapshot('午盘休市预热').catch(() => {}); }
  if (secs >= 15 * 3600 + 30 * 60 + 30 && !qbSnapFlags.has('close' + key)) { qbSnapFlags.add('close' + key); buildQbSnapshot('尾盘休市预热').catch(() => {}); }
}
// 启动检查：无快照或已不新鲜（隔夜/换日）→ 后台预热一次，保证当天首次打开也是秒开
function warmQuoteSnapshot() {
  let ts = 0;
  try { ts = fs.statSync(QB_SNAP_FILE).mtimeMs; } catch (e) {}
  if (!ts || !qbSnapFresh(ts)) buildQbSnapshot('启动预热').catch(() => {});
}

try {
  const saved = JSON.parse(fs.readFileSync(SKELETON_FILE, 'utf8'));
  let purged = 0;
  for (const [k, v] of Object.entries(saved || {})) {
    const rows = new Map();
    for (const [code, r] of (v.rows || [])) {
      if (isDelisted(r)) { purged++; continue; }    // 载入即剔除历史遗留的退市股
      rows.set(code, r);
    }
    LIST_SKELETON.set(k, { total: v.total || 0, ts: v.ts || 0, rows });
  }
  if (purged) console.log(`[skeleton] 载入时剔除退市股 ${purged} 只`);
} catch (e) { /* 无历史骨架 */ }

function skeletonUpsert(fsKey, rows, total) {
  let e = LIST_SKELETON.get(fsKey);
  if (!e) { e = { rows: new Map(), total: 0, ts: 0 }; LIST_SKELETON.set(fsKey, e); }
  for (const r of rows) {
    if (!r || !r.f12) continue;
    if (isDelisted(r)) { e.rows.delete(String(r.f12)); continue; }  // 写入时也不收退市股
    e.rows.set(String(r.f12), r);
  }
  if (total) e.total = total;
  e.ts = Date.now();
  if (!skeletonSaveTimer) skeletonSaveTimer = setTimeout(() => {   // 防抖落盘，重启后骨架仍在
    skeletonSaveTimer = null;
    try {
      const out = {};
      for (const [k, v] of LIST_SKELETON) out[k] = { total: v.total, ts: v.ts, rows: [...v.rows.entries()] };
      fs.writeFileSync(SKELETON_FILE, JSON.stringify(out));
    } catch (e2) { /* 落盘失败不影响服务 */ }
  }, 5000).unref();
}
function skeletonUsable(fsKey) {
  const e = LIST_SKELETON.get(fsKey);
  if (!e || e.rows.size < 50) return null;
  if (e.total && e.rows.size < e.total * 0.9) return null;   // 覆盖率不足（东财还没拉全过）不用
  if (!e.total && e.rows.size < 500) return null;
  return e;
}

// 骨架缺口回补：东财 total > rows.size 时（新股上市 / 预填遗漏，曾漏 380 只导致全A股榜缺股），
// 用腾讯全量榜单（沪深，按成交额降序翻页，当日有成交的必然出现）+ 雪球（北交所，腾讯榜单不含）
// 翻页拉全量 upsert 进骨架。10 分钟节流、后台执行，不阻塞请求。
const SK_BACKFILL = { ts: 0, running: false };
async function skeletonBackfill() {
  const fsKey = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048';
  const e = LIST_SKELETON.get(fsKey);
  if (!e || SK_BACKFILL.running || Date.now() - SK_BACKFILL.ts < 10 * 60 * 1000) return;
  if (e.total && e.rows.size >= e.total) return;             // 已拉全
  SK_BACKFILL.running = true;
  const before = e.rows.size;
  try {
    const subFs = fsKey.split(',').filter(p => !p.includes('t:81')).join(',');
    const pass = makeScopeFilter(subFs);
    for (let i = 0; i < 80; i++) {                            // 8000 只封顶，覆盖 ~5900 全量
      let batch = [];
      try { batch = await txRank('Turnover', i * 100, 100); } catch (err) { break; }
      skeletonUpsert(fsKey, batch.filter(pass), e.total);
      if (batch.length < 100) break;
    }
    for (let p = 1; p <= 6; p++) {                            // 北交所缺口：雪球翻页补
      let bj = [];
      try { bj = await xqBjRank('f3', p, 100, 1); } catch (err) { break; }
      skeletonUpsert(fsKey, bj, e.total);
      if (bj.length < 100) break;
    }
    console.log(`[skeleton] 缺口回补：${before} -> ${e.rows.size} / 目标 ${e.total}`);
  } catch (err) { /* 静默：下次再补 */ }
  finally { SK_BACKFILL.running = false; SK_BACKFILL.ts = Date.now(); }
}

// ===== 骨架数据新鲜度与全量刷新 =====
// 东财长时间不可用时，骨架里的行情快照会停在旧交易日（实测曾滞后一天，排行榜显示前一天涨跌幅）。
// 用腾讯批量行情（qt.gtimg，覆盖沪深+创业板+科创板；北交所行由雪球榜单刷新）全量刷新骨架行情字段，
// 并给每行打 f124 时间戳（数据时点），供 stale 判断。
function skeletonDataTime(e) {
  let maxTs = 0, n = 0;
  for (const [, r] of e.rows) {
    const t = +r.f124 || 0;
    if (t > maxTs) maxTs = t;
    if (++n >= 300) break;
  }
  return maxTs;
}
function skeletonStale(e) {
  const ts = skeletonDataTime(e);
  if (!ts) return true;                                        // 无时间戳（旧东财数据）→ 视为旧
  return Date.now() / 1000 - ts > 4 * 3600;                    // 距最近一次数据 > 4 小时
}
const SK_SWEEP = { ts: 0, running: false };
function toTxSymbolOf(code) {
  return /^(6)/.test(code) ? 'sh' + code : /^(4|8|92)/.test(code) ? 'bj' + code : 'sz' + code;
}
async function skeletonRefreshSweep(reason) {
  if (SK_SWEEP.running || Date.now() - SK_SWEEP.ts < 10 * 60 * 1000) return;
  // 汇总所有骨架里的代码（全 fs 去重）
  const codes = new Set();
  for (const [, e] of LIST_SKELETON) for (const [code] of e.rows) codes.add(code);
  if (!codes.size) return;
  SK_SWEEP.running = true;
  const list = [...codes];
  const t0 = Date.now();
  try {
    // 腾讯批量行情：50 只/请求，4 并发
    const fresh = new Map();
    const chunks = [];
    for (let i = 0; i < list.length; i += 50) chunks.push(list.slice(i, i + 50));
    let done = 0;
    const workers = Array(4).fill(0).map(async () => {
      while (chunks.length) {
        const chunk = chunks.shift();
        if (!chunk) break;
        try {
          const q = await fetchTencent(chunk.map(toTxSymbolOf));
          for (const code of chunk) {
            const d = q[code];
            if (!d || !(d.price > 0)) continue;               // 停牌/未上市：保留旧行
            fresh.set(code, {
              f2: d.price, f3: d.pct, f5: d.volume, f6: d.amount || 0,
              f8: d.turnover, f10: d.volRatio != null ? d.volRatio : '-',
              f14: d.name, f15: d.high, f16: d.low, f17: d.open, f18: d.preClose,
              f20: d.totalCap || 0, f21: d.floatCap || 0,
              f124: Math.floor(Date.now() / 1000)
            });
          }
        } catch (e) { /* 单块失败不致命 */ }
        done += chunk.length;
      }
    });
    await Promise.all(workers);
    // 合并进每个 fs 骨架（保留 f12/f13/f104 等骨架字段，行情字段用新值覆盖）
    let touched = 0;
    for (const [, e] of LIST_SKELETON) {
      for (const [code, old] of e.rows) {
        const fr = fresh.get(code);
        if (fr) { e.rows.set(code, Object.assign({}, old, fr)); touched++; }
      }
      e.ts = Date.now();
    }
    skeletonSaveFlush();
    SK_SWEEP.ts = Date.now();
    console.log(`[skeleton] 全量刷新(${reason || 'stale'})：${fresh.size}/${list.length} 只有新行情，更新 ${touched} 行，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    console.log('[skeleton] 全量刷新失败：' + err.message);
  } finally { SK_SWEEP.running = false; }
}
function skeletonSaveFlush() {                                 // 立即落盘（sweep 是低频大改动）
  try {
    const out = {};
    for (const [k, v] of LIST_SKELETON) out[k] = { total: v.total, ts: v.ts, rows: [...v.rows.entries()] };
    fs.writeFileSync(SKELETON_FILE, JSON.stringify(out));
  } catch (e) { /* 落盘失败不影响服务 */ }
}
// 北交所骨架行腾讯 qt.gtimg 也报价（bj 前缀），上面的 sweep 已按前缀统一处理，无需单独源

// 行情列表/排行：fs=市场筛选, fid=排序字段(f2现价 f3涨幅 f5成交量 f6成交额 f8换手 f10量比 f20市值 f12代码 f14名称), po=1降序/0升序
app.get('/api/list', async (req, res) => {
  const { fs = QB_FS_ALL, fid = 'f3', pn = '1', pz: requestedSize = '50', po = '1' } = req.query;
  const tracked = fs === QB_FS_ALL && fid === 'f12' && po === '0';
  const ranked = ['f3', 'f6', 'f8', 'f10'].includes(fid) && !fs.startsWith('m:90') && !fs.startsWith('b:');
  const pageNumber = Number(pn);
  if ((tracked || ranked) && (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000)) {
    return res.json({ code: 1, msg: '页码无效', list: [] });
  }
  const pz = tracked || ranked ? Math.min(QB_PAGE_SIZE, Math.max(1, Math.floor(Number(requestedSize) || 50))) : requestedSize;
  const pagination = (source, nextPage, complete = false) => tracked ? { pagination: { source, nextPage, complete } } : {};
  const respondWithEquityUniverse = () => {
    if (!tracked) return false;
    const version = typeof req.query.uv === 'string' ? req.query.uv : undefined;
    const page = equityUniverse.list({ offset: (pageNumber - 1) * pz, limit: pz, version });
    if (page.versionMismatch) {
      res.json({ code: 1, msg: '证券名单版本已更新，请重新加载', list: [], membershipCoverage: equityUniverse.status().membershipCoverage });
      return true;
    }
    const current = page.snapshot;
    if (!current || !['authoritative', 'provider-complete'].includes(current.membershipCoverage)) return false;

    const lastPage = Math.ceil(page.total / pz);
    const expected = Math.max(0, Math.min(pz, page.total - (pageNumber - 1) * pz));
    const nextPage = pageNumber < lastPage ? pageNumber + 1 : null;
    const complete = expected > 0 && page.list.length === expected && nextPage == null;
    const rows = page.list.map(security => ({
      f2: null, f3: null, f5: null, f6: null, f8: null, f10: null,
      f12: security.code,
      f13: security.market === 'SH' ? 1 : 0,
      f14: security.name,
      market: security.market,
      status: security.status,
    }));
    res.json({
      code: 0,
      source: 'sina+xueqiu',
      total: page.total,
      list: rows,
      membershipCoverage: equityUniverse.status().membershipCoverage,
      universeCapturedAt: current.capturedAt,
      pagination: { source: 'sina+xueqiu', nextPage, complete, version: current.capturedAt },
    });
    return true;
  };
  const rankPage = (source, candidates, size) => ({
    code: 0, source, partial: true, total: candidates.length,
    list: candidates.slice((pageNumber - 1) * size, pageNumber * size),
    nextPage: pageNumber * size < candidates.length ? pageNumber + 1 : null,
  });
  const path = `/api/qt/clist/get?pn=${pn}&pz=${pz}&po=${String(po) === '0' ? 0 : 1}&np=1&fltt=2&invt=2&fid=${fid}&fs=${encodeURIComponent(fs)}&fields=f2,f3,f5,f6,f8,f10,f12,f13,f14,f15,f16,f17,f18,f20,f21,f104,f105,f128,f134,f124`;
  try {
    // 东财板块(涨/跌家数)偶发限流，重试几次以提高 breadth 数据命中率，避免无意义回落到新浪（新浪无涨跌家数）
    let j = null;
    for (let a = 0; a < 3; a++) {
      if (push2CircuitOpen()) break;          // 熔断中：不白等，直接走骨架兜底
      try {
        const r = await fetchPush2(path);
        if (r && r.data && r.data.diff && r.data.diff.length) { j = r; break; }
      } catch (e) { /* 重试 */ }
      await new Promise(r => setTimeout(r, 600));
    }
    if (j && j.data && j.data.diff && j.data.diff.length) {
      const diff = Array.isArray(j.data.diff) ? j.data.diff : Object.values(j.data.diff);
      if (fs.startsWith('m:90')) await enrichBoardTotals(diff); // 板块：补齐总家数/平盘家数
      else {
        const alive = tracked
          ? diff.filter(stock => listedEquityMarket(stock)).map(withListingStatus)
          : dropDelisted(diff);                                 // 普通排行榜继续排除已退市记录
        const total = Number(j.data.total);
        const expected = Math.min(pz, total - (pageNumber - 1) * pz);
        const exact = tracked && Number.isSafeInteger(total) && expected > 0 && alive.length === expected;
        const knownUniverse = tracked ? equityUniverse.list({ offset: 0, limit: 1 }) : null;
        const countMismatch = tracked && knownUniverse.snapshot && total !== knownUniverse.total;
        const cappedWithoutUniverse = tracked && !knownUniverse.snapshot && total === 500;
        if (tracked && (!exact || countMismatch || cappedWithoutUniverse)) {
          throw new Error(countMismatch
            ? '东财名单数量与已校验证券名单不一致'
            : cappedWithoutUniverse
              ? '东财仅报告 500 条，且没有独立完整名单可核验'
              : '东财名单分页数量不完整');
        }
        skeletonUpsert(fs, alive, j.data.total);                // 个股列表：累积进骨架缓存（限流时兜底）
        const last = pageNumber * pz >= total;
        return res.json({ code: 0, total: j.data.total, list: sortLocal(alive, fid, po),
          ...(ranked && { nextPage: diff.length === Number(pz) && !last ? pageNumber + 1 : null,
            partial: !last && diff.length < Number(pz) }),
          ...(tracked && { membershipCoverage: exact && last ? 'provider-complete' : 'partial',
            ...pagination('eastmoney', exact && !last ? pageNumber + 1 : null, exact && last) }) });
      }
      return res.json({ code: 0, total: j.data.total, list: sortLocal(diff, fid, po) });
    }
    throw new Error('data empty');
  } catch (e) {
    if (respondWithEquityUniverse()) return;
    // 板块：新浪备用源（东财板块接口不可用时，从新浪成分股统计涨跌家数，保证三列有数据）
    try {
      if (fs.startsWith('m:90+t:2') || fs.startsWith('m:90+t:3')) {
        const kind = fs.startsWith('m:90+t:2') ? 'hy' : 'gn';
        const list = sortLocal(await fetchSinaBoards(kind), fid, po);
        await sinaBoardBreadth(list); // 用新浪成分股统计 涨/跌/平 家数，写回 f104/f105/fFlat
        return res.json({ code: 0, source: 'sina', total: list.length, list });
      }
      // 新浪板块成分股：对外的板块代码是 xl_ 前缀（东财为 BK 开头）
      if (fs.startsWith('b:') && !fs.startsWith('b:BK')) {
        const code = fs.slice(2);
        const node = resolveSinaNode(code);
        const tries = [node];
        if (node.startsWith('new_')) tries.push(node.replace(/^new_/, 'gn_'));
        else if (node.startsWith('gn_')) tries.push(node.replace(/^gn_/, 'new_'));
        let list = null, lastErr = null;
        for (const n of tries) {
          try {
            list = await fetchSinaNode(n, +pn, SINA_SORT[fid], +pz, po);
            SINA_NODE.set(code, n);
            break;
          } catch (err) { lastErr = err; }
        }
        if (list) return res.json({ code: 0, source: 'sina', total: 0, list: sortLocal(list, fid, po) });
        throw lastErr || new Error('sina node failed');
      }
    } catch (e2) { return res.json({ code: 1, msg: e.message + ' / ' + e2.message, list: [] }); }
    // 骨架兜底（优先于榜单回退）：此前东财成功拉全过的 fs，限流时按骨架本地排序分页，保证全量列表不缩水
    const sk = skeletonUsable(fs);
    if (sk && !(fid === 'f8' && [...sk.rows.values()].some(row => !Number.isFinite(wlxNum(row.f8))))) {
      if (skeletonStale(sk)) skeletonRefreshSweep('stale').catch(() => {});   // 数据停在旧交易日：后台刷新，本次先返回
      if (sk.total && sk.rows.size < sk.total) skeletonBackfill().catch(() => {});   // 有缺口：后台回补
      const need = Math.min(+pz || 50, 300);
      const skeletonRows = [...sk.rows.values()];
      const candidates = sortLocal(tracked
        ? skeletonRows.filter(stock => listedEquityMarket(stock)).map(withListingStatus)
        : dropDelisted(skeletonRows), fid, po);
      if (ranked) return res.json({ ...rankPage('skeleton', candidates, need), stale: skeletonStale(sk),
        partial: !(sk.total && sk.rows.size >= sk.total) });
      const page = candidates.slice((+pn - 1) * need, (+pn) * need);
      if (page.length) return res.json({ code: 0, source: 'skeleton', stale: skeletonStale(sk), total: sk.rows.size,
        ...(tracked && { membershipCoverage: 'partial' }), list: page,
        ...pagination('skeleton', pageNumber * need < sk.rows.size ? pageNumber + 1 : null) });
    }
    if (tracked) return res.json({ code: 1, msg: '当前没有可用的完整证券名单', list: [], total: 0,
      membershipCoverage: 'partial', pagination: { source: 'unavailable', nextPage: null, complete: false } });
    const bjOnly = fs.split(',').every(part => part.includes('t:81'));
    if (fid === 'f8' && ranked && !bjOnly) {
      const markets = fs.split(',').filter(part => !part.includes('t:81')).join(',');
      const stocks = await fetchSinaRanks(markets, fid, po);
      const bj = fs.includes('t:81') ? await xqBjRank('f8', 1, 100, po).catch(() => []) : [];
      const candidates = sortLocal([...new Map(stocks.concat(dropDelisted(bj))
        .filter(row => wlxNum(row.f8) !== null).map(row => [row.f13 + '.' + row.f12, row])).values()], fid, po);
      if (!candidates.length) return res.json({ code: 1, msg: '备用数据源暂无换手率榜', list: [] });
      const source = bj.length ? (stocks.length ? 'sina+xueqiu' : 'xueqiu') : 'sina';
      return res.json(rankPage(source, candidates, pz));
    }
    // 北交所：雪球独立源（腾讯榜单不含北交所，东财 clist 不可用）
    if (fs.includes('t:81')) {
      const parts = fs.split(',').map(x => x.trim()).filter(Boolean);
      const mixed = parts.length > 1;   // 混合榜（沪深+北交所）与纯北交所榜分开处理
      try {
        if (!mixed) {
          const size = Math.min(+pz || 50, 100);
          const list = await xqBjRank(fid, +pn, size, po);
          const alive = dropDelisted(list).filter(row => fid !== 'f8' || Number.isFinite(wlxNum(row.f8)));
          return res.json({ code: 0, source: 'xueqiu', total: alive.length, list: sortLocal(alive, fid, po),
            ...(ranked && { nextPage: list.length >= size ? pageNumber + 1 : null, partial: list.length !== alive.length }) });
        }
        // 混合榜回退：腾讯沪深榜 + 雪球北交所榜合并后本地重排（东财临时限流时保证三市同榜）
        const subFs = parts.filter(p => !p.includes('t:81')).join(',');
        const need = Math.min(+pz || 50, 200);
        const sort = TX_SORT[fid] || 'PriceRatio';
        const pass = makeScopeFilter(subFs);
        let raw = [];
        for (let i = 0; i < 4; i++) {
          let batch = [];
          try { batch = await txRank(sort, i * 100, 100, po); } catch (err) { break; }
          raw = raw.concat(batch.filter(pass));
          if (batch.length < 100) break;
        }
        let bj = [];
        try { bj = await xqBjRank(fid, 1, 100, po); } catch (e) { /* 北交所拉取失败则退化沪深榜 */ }
        let mainlandSource = 'tencent';
        if (ranked && !dropDelisted(raw).length && fid !== 'f10') {
          raw = await fetchSinaRanks(subFs, fid, po);
          mainlandSource = 'sina';
        }
        const list = sortLocal(dropDelisted([...new Map(raw.concat(bj).map(row => [row.f13 + '.' + row.f12, row])).values()]), fid, po);
        if (ranked) {
          if (!list.length) return res.json({ code: 1, msg: '备用数据源暂无榜单', list: [] });
          const source = !raw.length ? 'xueqiu' : !bj.length ? mainlandSource
            : mainlandSource === 'sina' ? 'sina+xueqiu' : 'tx+xueqiu';
          return res.json(rankPage(source, list, need));
        }
        const start = (+pn - 1) * need;
        const page = list.slice(start, start + need);
        return res.json({ code: 0, source: 'tx+xueqiu', partial: true, total: list.length, list: page,
          ...pagination('tx+xueqiu', start + need < list.length ? pageNumber + 1 : null) });
      } catch (e2) { return res.json({ code: 1, msg: '北交所: ' + e2.message, list: [] }); }
    }
    // 仅普通 A 股榜单有腾讯回退
    if (fs.startsWith('m:90') || fs.startsWith('b:')) return res.json({ code: 1, msg: e.message, list: [] });
    try {
      const need = Math.min(+pz || 50, 200);
      const sort = TX_SORT[fid] || 'PriceRatio';
      const pass = makeScopeFilter(fs);
      const per = 100;
      const maxPages = 4;
      let raw = [], list = [];
      for (let i = 0; i < maxPages; i++) {
        let batch = [];
        try { batch = await txRank(sort, i * per, per, po); }
        catch (err) { break; }                                 // 单页失败不整体报废
        raw = raw.concat(batch);
        list = dropDelisted(raw.filter(pass));                 // 榜单兜底同样剔除退市股
        if (batch.length < per) break;
      }
      // 腾讯只认涨幅/成交额/量比三种排序，其他列本地排序
      list = sortLocal([...new Map(list.map(row => [row.f13 + '.' + row.f12, row])).values()], fid, po);
      const total = list.length;
      if (ranked && total) return res.json(rankPage('tencent', list, need));
      const start = (+pn - 1) * need;
      list = list.slice(start, start + need);
      if (total) return res.json({ code: 0, source: 'tencent', partial: true, total, list });
      throw new Error('榜单无数据');
    } catch (e2) {
      // 腾讯榜也覆盖不到（典型是科创板）→ 新浪分市场节点
      if (ranked && fid !== 'f10') {
        const rows = await fetchSinaRanks(fs, fid, po);
        if (rows.length) {
          const candidates = new Map(rows.map(row => [row.f13 + '.' + row.f12, row]));
          return res.json(rankPage('sina', sortLocal([...candidates.values()], fid, po), pz));
        }
      }
      try {
        const nodes = sinaNodesFor(fs);
        const num = Math.min(+pz || 50, 80);
        if (!ranked && nodes.length) {
          const lists = await Promise.all(nodes.map(n => fetchSinaNode(n, +pn, SINA_SORT[fid], num, po)));
          const list = sortLocal(dropDelisted([].concat(...lists)), fid, po).slice(0, num);
          if (list.length && fid !== 'f10') return res.json({ code: 0, source: 'sina', partial: true, total: list.length, list });
        }
      } catch (e3) { /* 继续降级 */ }
      res.json({ code: 1, msg: e.message + ' / ' + e2.message, list: [] });
    }
  }
});

// 批量实时行情（自选股、持仓用）：优先东财，失败回退腾讯
app.get('/api/ulist', async (req, res) => {
  const { secids = '', fields = 'f2,f3,f12,f13,f14,f15,f16,f17,f18' } = req.query;
  if (!secids) return res.json({ code: 0, list: [] });
  const path = `/api/qt/ulist.np/get?ut=${UT}&secids=${secids}&fltt=2&invt=2&fields=${fields}`;
  try {
    const j = await fetchPush2(path);
    if (j.data && j.data.diff && j.data.diff.length) return res.json({ code: 0, list: j.data.diff });
    throw new Error('data empty');
  } catch (e) {
    try {
      const t = await fetchTencent(secids.split(',').map(toTxSymbol));
      const list = secids.split(',').filter(s => t[s.split('.')[1]]).map(s => {
        const d = t[s.split('.')[1]];
        return { f2: d.price, f3: d.pct, f6: d.amount, f8: d.turnover, f10: d.volRatio,
          f12: s.split('.')[1], f13: s.startsWith('1.') ? 1 : 0, f14: d.name };
      });
      if (!list.length) throw new Error('tx data empty');
      res.json({ code: 0, source: 'tencent', list });
    } catch (e2) { res.json({ code: 1, msg: e.message + ' / ' + e2.message, list: [] }); }
  }
});

// ===== 个股所属板块（行业 + 概念 + 地域）：实时涨幅 / 个股排名 / 领涨股 =====
// 用于个股详情下方的「所属板块涨幅榜」，以及底部「板块」面板、板块下钻。
// 数据源：新浪财经（本环境东财 clist / stock/get 被网络层阻断、ulist 亦不稳；新浪稳定可用）。
//   ① 板块列表 + 实时涨跌幅 + 领涨股：newFLJK.php（class=概念 / area=地域 / industry=行业），
//      返回 GBK 编码需解码；同时给出板块节点代码（gn_ / diyu_ / hangye_）。
//   ② 个股所属概念/行业：新浪公司资料页 vCI_CorpOtherInfo（概念区含 #gn_ 节点链接，行业区含名称）。
//   ③ 个股所属地域名称：东财 ulist 的 f102（新浪地域页不含地域板块），再模糊匹配新浪地域节点。
//   ④ 板块成分股 + 个股排名：getHQNodeData(node) + getHQNodeStockCount(node)（按涨跌幅降序）。
const STOCK_BOARDS_CACHE = new Map(); // secid -> { ts, list }
const BOARD_CONST_CACHE = new Map();  // node -> { ts, total, stocks[] }
const SINA_MAP = { ts: 0, byNode: new Map(), byName: new Map() };

// ===== 同花顺板块排名兜底：东财 clist 被封时，成分股涨幅名次改用 THS 详情页（默认按涨跌幅降序、自带序号列）=====
// 板块名单（行业 thshy 140 + 概念 gn 361）24h 缓存；成分排名按板块 30min 缓存；分页 order/desc/page/N/code/ 实测可用
const THS_BOARD_MAP = { ts: 0, byName: new Map() };   // name -> { code, cat }
async function thsBoardMap() {
  if (THS_BOARD_MAP.ts && Date.now() - THS_BOARD_MAP.ts < 24 * 3600 * 1000) return THS_BOARD_MAP;
  const gbk = async url => {
    const r = await fetch(url, { headers: { ...UA, Referer: 'https://q.10jqka.com.cn/' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('ths ' + r.status);
    return new TextDecoder('gbk').decode(Buffer.from(await r.arrayBuffer()));
  };
  const re = /detail\/code\/(\d+)\/"[^>]*>([^<]+)</g;
  const add = (txt, cat) => { for (const m of txt.matchAll(re)) { const name = m[2].trim(); if (name && !THS_BOARD_MAP.byName.has(name)) THS_BOARD_MAP.byName.set(name, { code: m[1], cat }); } };
  for (const cat of ['gn', 'thshy']) {
    try { add(await gbk(`https://q.10jqka.com.cn/${cat}/`), cat); } catch (e) { /* 单类失败不致命 */ }
  }
  THS_BOARD_MAP.ts = Date.now();
  console.log(`[ths-boards] 板块名映射 ${THS_BOARD_MAP.byName.size} 个`);
  return THS_BOARD_MAP;
}
const THS_RANK_CACHE = new Map();   // thsCode -> { ts, ranks: Map(code->序号), size, capped }
async function thsBoardRanking(ths, typeHint) {
  const hit = THS_RANK_CACHE.get(ths.code);
  if (hit && Date.now() - hit.ts < 30 * 60 * 1000) return hit;
  const gbk = async url => {
    const r = await fetch(url, { headers: { ...UA, Referer: `https://q.10jqka.com.cn/${ths.cat}/` }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('ths ' + r.status);
    return new TextDecoder('gbk').decode(Buffer.from(await r.arrayBuffer()));
  };
  const ranks = new Map();
  let capped = false, expected = null;   // 页大小：行业 20/页、概念 10/页，动态识别
  for (let p = 1; p <= 20; p++) {   // 最多 20 页，超大板块超出部分放弃
    const url = p === 1
      ? `https://q.10jqka.com.cn/${ths.cat}/detail/code/${ths.code}/`
      : `https://q.10jqka.com.cn/${ths.cat}/detail/order/desc/page/${p}/code/${ths.code}/`;
    let txt;
    try { txt = await gbk(url); } catch (e) { break; }
    const rows = [...txt.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => m[1].replace(/<[^>]+>/g, '~').replace(/~+/g, '~'));
    let added = 0;
    for (const row of rows) {
      const cells = row.split('~').map(s => s.trim()).filter(Boolean);
      const seq = parseInt(cells[0], 10);
      if (!Number.isFinite(seq) || !/^\d{6}$/.test(cells[1] || '')) continue;
      if (!ranks.has(cells[1])) { ranks.set(cells[1], seq); added++; }
    }
    if (expected == null && added > 0) expected = added;
    if (added === 0 || (expected != null && added < Math.max(3, Math.floor(expected / 2)))) break;   // 末页（不足半页）
    if (p === 20) capped = true;
  }
  const out = { ts: Date.now(), ranks, size: ranks.size, capped };
  THS_RANK_CACHE.set(ths.code, out);
  return out;
}
function normBoardName(s) {
  return String(s || '')
    .replace(/[ⅠⅡⅢⅣ\s]/g, '')
    .replace(/(板块|概念|省|市|自治区|地区|指数)$/, '')
    .trim();
}
function sinaNodeType(node) {
  if (node.startsWith('gn_')) return '概念';
  if (node.startsWith('diyu_')) return '地域';
  if (node.startsWith('hangye_')) return '行业';
  return '板块';
}
async function fetchSinaGbk(url, referer) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': referer || 'https://money.finance.sina.com.cn/' },
      signal: ctrl.signal
    });
    const buf = Buffer.from(await r.arrayBuffer());
    return new TextDecoder('gbk').decode(buf);
  } finally { clearTimeout(id); }
}
// 并发受限的 map
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// 构建新浪板块地图：node -> { name, pct, count, leader }
async function buildSinaBoardMap() {
  const maps = {};
  for (const param of ['class', 'area', 'industry']) {
    try {
      const txt = await fetchSinaGbk(`https://money.finance.sina.com.cn/q/view/newFLJK.php?param=${param}`, 'https://money.finance.sina.com.cn/');
      const i = txt.indexOf('{'), j = txt.lastIndexOf('}');
      if (i < 0 || j < 0) continue;
      const obj = JSON.parse(txt.slice(i, j + 1));
      for (const [node, val] of Object.entries(obj)) {
        const p = val.split(',');
        maps[node] = {
          name: p[1],
          pct: parseFloat(p[5]),
          count: parseInt(p[2], 10) || 0,
          leader: { code: p[8], pct: parseFloat(p[9]), price: parseFloat(p[10]), name: p[12] }
        };
      }
    } catch (e) { /* 单个类型失败不致命 */ }
  }
  SINA_MAP.byNode.clear();
  SINA_MAP.byName.clear();
  for (const [node, info] of Object.entries(maps)) {
    SINA_MAP.byNode.set(node, info);
    SINA_MAP.byName.set(normBoardName(info.name), node);
  }
  // 全部源失败 → 不落缓存时间戳，让下次请求重试（否则空地图被永久缓存，板块页一直"数据不可用"）
  if (!SINA_MAP.byNode.size) { SINA_MAP.ts = 0; console.warn('[sina-boards] 构建结果为空，不缓存待重试'); return; }
  SINA_MAP.ts = Date.now();
  console.log(`[sina-boards] 板块地图已构建：${SINA_MAP.byNode.size} 个`);
}

// 板块成分股（按涨跌幅降序）+ 总数，按节点缓存 60s
async function getBoardConstituents(node) {
  const cached = BOARD_CONST_CACHE.get(node);
  if (cached && Date.now() - cached.ts < 60000) return cached;
  const base = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/';
  const headers = { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://vip.stock.finance.sina.com.cn/' };
  const nodeParam = encodeURIComponent(node);
  let total = null;
  try {
    const response = await fetch(base + 'Market_Center.getHQNodeStockCount?node=' + nodeParam,
      { headers, signal: AbortSignal.timeout(8000) });
    if (response.ok) {
      const count = await response.json();
      const value = String(count?.count ?? count ?? '').trim();
      if (/^\d+$/.test(value)) total = Number(value);
    }
  } catch { /* 有效名单仍可单独使用 */ }

  const stocks = [];
  let partial = true;
  for (let page = 1; page <= 15; page++) {
    try {
      const response = await fetch(base + 'Market_Center.getHQNodeData?page=' + page
        + '&num=80&sort=changepercent&asc=0&node=' + nodeParam, { headers, signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('新浪成分股接口不可用');
      const rows = await response.json();
      if (!Array.isArray(rows) || rows.some(row => !/^\d{6}$/.test(row?.code))) break;
      stocks.push(...rows);
      if ((total > 0 && stocks.length >= total) || rows.length < 80) {
        partial = total > stocks.length;
        break;
      }
    } catch { break; }
  }
  if (partial && !stocks.length) throw new Error('板块成分股加载失败，请稍后重试');
  stocks.sort((a, b) => b.changepercent - a.changepercent);
  const result = { ts: Date.now(), total: total ?? stocks.length, stocks, partial };
  if (!partial) BOARD_CONST_CACHE.set(node, result);
  return result;
}

// 行业二级名 → 新浪一级/二级行业节点（名称不完全一致时的兜底）
function industryAlias(name) {
  const alias = { '白酒': '酒、饮料和精制茶制造业', '白酒Ⅱ': '酒、饮料和精制茶制造业' };
  const t = alias[String(name || '').trim()];
  if (t) return SINA_MAP.byName.get(normBoardName(t)) || null;
  return null;
}

// 取个股所属板块节点：概念来自新浪资料页 #gn_ 链接；行业来自资料页名称；地域来自东财 f102 名称
async function getStockBoardsRaw(secid) {
  const [market, code] = secid.split('.');
  const sym = (market === '1' ? 'sh' : 'sz') + code;
  const boards = []; // { node, type }
  let corp = null;
  try {
    corp = await fetchSinaGbk(`https://vip.stock.finance.sina.com.cn/corp/go.php/vCI_CorpOtherInfo/stockid/${code}/menu_num/5.phtml`, 'https://vip.stock.finance.sina.com.cn/');
  } catch (e) { /* 资料页失败则仅行业/概念缺失 */ }
  if (corp) {
    const seen = new Set();
    const re = /#(gn_[a-zA-Z0-9]+|hangye_[a-zA-Z0-9]+|diyu_[a-zA-Z0-9]+)/g;
    let m;
    while ((m = re.exec(corp))) {
      if (!seen.has(m[1])) { seen.add(m[1]); if (SINA_MAP.byNode.has(m[1])) boards.push({ node: m[1], type: sinaNodeType(m[1]) }); }
    }
    const ii = corp.indexOf('所属行业板块');
    if (ii >= 0) {
      const seg = corp.slice(ii, ii + 900);
      const mm = /<td class="ct" align="center">([^<]+?)<\/td>/.exec(seg);
      if (mm) {
        const indName = mm[1].trim();
        let node = SINA_MAP.byName.get(normBoardName(indName));
        if (!node) node = industryAlias(indName);
        if (node && !boards.find(b => b.node === node)) boards.push({ node, type: '行业' });
      }
    }
  }
  // 地域：东财 ulist f102 名称 → 新浪地域节点（模糊匹配）
  try {
    let d = null;
    for (let k = 0; k < 3 && !d; k++) {
      try {
        const j = await fetchPush2(`/api/qt/ulist.np/get?ut=${UT}&secids=${secid}&fltt=2&invt=2&fields=f12,f14,f100,f102,f103`);
        if (j && j.data && j.data.diff && j.data.diff[0]) d = j.data.diff[0];
      } catch (e) {}
    }
    if (d && d.f102) {
      const rk = normBoardName(d.f102);
      let node = SINA_MAP.byName.get(rk);
      if (!node) {
        for (const [n, info] of SINA_MAP.byNode) {
          if (info.name.includes(rk) || rk.includes(info.name)) { node = n; break; }
        }
      }
      if (node && !boards.find(b => b.node === node)) boards.push({ node, type: '地域' });
    }
  } catch (e) {}
  return { boards, sym };
}

// ===== 东财「个股所属板块」主路径：一次拿全行业 / 概念 / 地域 / 风格 =====
// slist/get?spt=3 → 个股关联板块全集（含实时涨跌幅 f3、领涨股 f128/f140、领涨股涨幅 f136）
// clist/get?fs=m:90+t:1/2/3 → 地域 / 行业 / 概念板块代码全集，用于给板块分类
// clist/get?fs=b:BKxxxx → 板块成分股（按涨幅降序），用于个股排名与下钻
// 相比旧的「新浪公司资料页 #gn_ 链接」方案，覆盖板块多得多，且很多新股资料页根本没有概念链接。
const EM_BOARD_TYPES = { map: new Map(), names: new Map(), ts: 0, building: null };
const EM_MEMBERS_CACHE = new Map(); // bk:code -> { ts, total, rank }
// 概念板块里属于「风格 / 指数 / 资金属性」的一类，单独成组（对齐同花顺 App 的「风格」分组）
const STYLE_BOARD_RE = /(低价股|高价股|百元股|微利股|亏损股|市盈|中盘股|大盘股|小盘股|权重股|风格|沪深A股|沪深京A股|沪股通|深股通|融资融券|转债标的|专精特新|QFII|社保重仓|机构重仓|基金(重仓|增仓)|昨日|趋势股|热股|MSCI|富时罗素|标准普尔|HS300|上证\d+|央视\d+|茅指数|行业龙头|股权分散|破净|次新|高送转|举牌|股通|含可转债|标普|富时)/i;

// push2 熔断：WAF 全断时每个请求都要先吃 2×4s 超时才走兜底（板块列表每 30s 刷新一次，
// 白白阻塞十几秒）。连续失败后 3 分钟内直接短路，到点再探一次，成功即恢复。
let EM_BREAK_UNTIL = 0;
async function fetchEmJson(path, timeout = 4000) {
  if (Date.now() < EM_BREAK_UNTIL) throw new Error('em circuit open（东财不可达，熔断中）');
  let last;
  for (const host of ['push2.eastmoney.com', '1.push2.eastmoney.com']) {
    try {
      const r = await fetch(`https://${host}${path}`, { headers: UA, signal: AbortSignal.timeout(timeout) });
      if (!r.ok) throw new Error('em ' + r.status);
      const j = await r.json();
      EM_BREAK_UNTIL = 0;           // 恢复
      return j;
    } catch (e) { last = e; }
  }
  EM_BREAK_UNTIL = Date.now() + 3 * 60 * 1000;
  throw last || new Error('em failed');
}
const emClistPath = (fs, pn, fields = 'f12,f14') =>
  `/api/qt/clist/get?ut=${UT}&pn=${pn}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&fs=${encodeURIComponent(fs)}&fields=${fields}`;

// 构建 BK 代码 → 类型（地域/行业/概念/风格），缓存 1 小时
async function buildEmBoardTypes() {
  if (EM_BOARD_TYPES.building) return EM_BOARD_TYPES.building;
  EM_BOARD_TYPES.building = (async () => {
    const map = new Map(), names = new Map();
    const groups = [['m:90+t:1', '地域'], ['m:90+t:2', '行业'], ['m:90+t:3', '概念']];
    const firsts = await Promise.all(groups.map(async ([fs, label]) => {
      try {
        const q = await fetchEmJson(emClistPath(fs, 1));
        return { fs, label, total: q.data?.total || 0, rows: q.data?.diff || [] };
      } catch (e) { return { fs, label, total: 0, rows: [] }; }
    }));
    const pages = [];
    firsts.forEach(f => {
      f.rows.forEach(r => { map.set(r.f12, f.label); names.set(r.f12, r.f14); });
      const maxPage = Math.min(Math.ceil(f.total / 100), 8);
      for (let pn = 2; pn <= maxPage; pn++) pages.push({ fs: f.fs, label: f.label, pn });
    });
    const rest = await mapLimit(pages, 6, async p => {
      try {
        const q = await fetchEmJson(emClistPath(p.fs, p.pn));
        return (q.data?.diff || []).map(r => [r.f12, r.f14, p.label]);
      } catch (e) { return []; }
    });
    rest.flat().forEach(([code, name, label]) => { map.set(code, label); names.set(code, name); });
    for (const [code, label] of map) {
      if (label === '概念' && STYLE_BOARD_RE.test(names.get(code) || '')) map.set(code, '风格');
    }
    EM_BOARD_TYPES.map = map;
    EM_BOARD_TYPES.names = names;
    EM_BOARD_TYPES.ts = Date.now();
    console.log(`[em-boards] 板块分类已构建：${map.size} 个`);
    return map;
  })().finally(() => { EM_BOARD_TYPES.building = null; });
  return EM_BOARD_TYPES.building;
}

function emBoardType(bk, name, industryName) {
  const t = EM_BOARD_TYPES.map.get(bk);
  if (t) return t;
  if (industryName && (name === industryName || name.startsWith(industryName))) return '行业';
  if (STYLE_BOARD_RE.test(name)) return '风格';
  if (/(板块|省|市|自治区)$/.test(name)) return '地域';
  return '概念';
}

// 板块成分股按涨幅降序分页：拿到总家数与该股排名；最多翻 4 页（400 名），缓存 5 分钟
async function getEmBoardMembers(bk, code) {
  const key = bk + ':' + code;
  const cached = EM_MEMBERS_CACHE.get(key);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) return cached;
  let total = 0, rank = null;
  for (let pn = 1; pn <= 4; pn++) {
    let q;
    try { q = await fetchEmJson(emClistPath('b:' + bk, pn, 'f12,f13,f14')); } catch (e) { break; }
    const d = q.data || {};
    total = d.total || total;
    const rows = d.diff || [];
    const idx = rows.findIndex(r => String(r.f12) === code);
    if (idx >= 0) { rank = (pn - 1) * 100 + idx + 1; break; }
    if (rows.length < 100) break;
  }
  const out = { ts: Date.now(), total, rank };
  EM_MEMBERS_CACHE.set(key, out);
  return out;
}

// ===== 东财板块成分（datacenter RPT_BOARD_CONSTITUENT）=====
// clist(b:BKxxxx) 全线被 WAF 拦截，但 datacenter 报表可用：既能取家数（result.count），
// 也能取成员代码 —— 配合腾讯批量行情自算「个股在板块内的涨跌幅名次」。
// 这是「指数成分 / 风格 / 机构持仓」类板块排名的绕过方案（新浪、同花顺均无这些成分表）。
const DC_BK_CACHE = new Map();   // bk -> { ts, count, list }
// datacenter 并发过高会返回 success:false（不是 HTTP 错误），必须当可重试错误处理；
// 全局信号量把并发压到 3，避免 31 个板块同时打过去被软限流。
const DC_SEM = { n: 0, q: [] };
async function dcAcquire() {
  if (DC_SEM.n < 3) { DC_SEM.n++; return; }
  await new Promise(r => DC_SEM.q.push(r));
}
function dcRelease() {
  const next = DC_SEM.q.shift();
  if (next) next(); else DC_SEM.n--;
}
async function dcGet(url, hdr, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    await dcAcquire();
    try {
      const res = await fetch(url, { headers: hdr, signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error('upstream ' + res.status);
      const j = await res.json();
      if (j && j.success === false) throw new Error(j.message || 'success=false');
      dcRelease();
      return j;
    } catch (e) {
      last = e;
      dcRelease();
      if (i < tries - 1) await new Promise(r => setTimeout(r, 200 + i * 200));
    }
  }
  throw last || new Error('datacenter failed');
}
async function dcBoardInfo(bk, needList) {
  const c = DC_BK_CACHE.get(bk);
  if (c && c.count > 0 && Date.now() - c.ts < 6 * 3600 * 1000 && (!needList || c.list)) return c;
  const base = 'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_BOARD_CONSTITUENT'
    + '&columns=SECURITY_CODE,SCODE&pageSize=500&pageNumber=1';
  const hdr = { 'User-Agent': UA['User-Agent'], Referer: 'https://data.eastmoney.com/' };
  const filters = encodeURIComponent(`(BOARD_CODE_BK="${bk}")`);
  try {
    const j = await dcGet(`${base}&filter=${filters}`, hdr);
    const count = (j.result && j.result.count) || 0;
    const list = [];
    for (const r of ((j.result && j.result.data) || [])) if (r.SECURITY_CODE) list.push(String(r.SECURITY_CODE));
    const out = { ts: Date.now(), count, list };
    if (count > 0) DC_BK_CACHE.set(bk, out);   // 空结果不缓存，留待下次重试
    return out;
  } catch (e) {
    console.log('[dc-board] ' + bk + ' 失败：' + e.message);
    return c || { ts: Date.now(), count: 0, list: [] };
  }
}
// 纯代码 → secid（北交所 4/8/92 开头必须先判，否则 920xxx 会被误当成沪市 B 股）
function codeSecid(c) {
  if (/^(4|8|92)/.test(c)) return '0.' + c;
  if (/^(6|9)/.test(c)) return '1.' + c;
  return '0.' + c;
}
// 用腾讯批量行情算板块内名次（按涨跌幅降序）。成员过多（>400）时只给家数，避免上百次请求。
// 结果按板块缓存 60s（多只股票共用同一板块榜，避免重复拉全量行情）。
const DC_RANK_CACHE = new Map();   // bk -> { ts, total, ranks: Map(code->rank) }
async function dcBoardRank(bk, code) {
  let c = DC_RANK_CACHE.get(bk);
  if (c && Date.now() - c.ts < 60 * 1000) {
    return { total: c.total, rank: c.ranks.has(code) ? c.ranks.get(code) : null };
  }
  const info = await dcBoardInfo(bk, true);
  if (!info.count) return null;
  if (info.count > 400 || !info.list.length) {
    DC_RANK_CACHE.set(bk, { ts: Date.now(), total: info.count, ranks: new Map() });
    return { total: info.count, rank: null };
  }
  const chunks = [];
  for (let i = 0; i < info.list.length; i += 60) chunks.push(info.list.slice(i, i + 60));
  const quotes = {};
  await mapLimit(chunks, 4, async ch => {
    try {
      const t = await fetchTencent(ch.map(c2 => toTxSymbol(codeSecid(c2))));
      Object.assign(quotes, t);
    } catch (e) { /* 单批失败忽略 */ }
  });
  const rows = info.list
    .map(c2 => ({ c: c2, pct: quotes[c2] && Number.isFinite(+quotes[c2].pct) ? +quotes[c2].pct : null }))
    .filter(x => x.pct != null);
  if (!rows.length) return { total: info.count, rank: null };
  rows.sort((a, b) => b.pct - a.pct);
  const ranks = new Map();
  rows.forEach((x, i) => ranks.set(x.c, i + 1));
  DC_RANK_CACHE.set(bk, { ts: Date.now(), total: info.count, ranks });
  return { total: info.count, rank: ranks.has(code) ? ranks.get(code) : null };
}

async function fetchEmStockBoards(secid) {
  if (!EM_BOARD_TYPES.ts || Date.now() - EM_BOARD_TYPES.ts > 60 * 60 * 1000) await buildEmBoardTypes();
  const code = secid.split('.')[1];
  const q = await fetchPush2(`/api/qt/slist/get?fltt=2&invt=2&ut=${UT}&fields=f12,f13,f14,f3,f4,f128,f136,f140,f152&secid=${secid}&pn=1&pz=100&spt=3&np=1&fid=f3&po=1`);
  const rows = q && q.data && q.data.diff;
  if (!Array.isArray(rows) || !rows.length) throw new Error('em slist empty');
  let industryName = '';
  try {
    const u = await fetchPush2(`/api/qt/ulist.np/get?ut=${UT}&secids=${secid}&fltt=2&invt=2&fields=f12,f14,f100,f102,f103`);
    industryName = (u && u.data && u.data.diff && u.data.diff[0] && u.data.diff[0].f100) || '';
  } catch (e) { /* 行业名只用于兜底分类 */ }
  const results = await mapLimit(rows, 6, async r => {
    const type = emBoardType(r.f12, r.f14, industryName);
    let members = null;
    try { members = await getEmBoardMembers(r.f12, code); } catch (e) { /* 排名尽力而为 */ }
    // 东财 clist 被封 → datacenter 成分表（RPT_BOARD_CONSTITUENT）+ 腾讯批量行情自算名次：
    // 这是「指数成分 / 风格 / 机构持仓」类板块唯一可行的排名来源（新浪/同花顺都没有这些成分表）
    let dcCount = null;
    try {
      const dc = await dcBoardRank(r.f12, code);
      if (dc) { dcCount = dc.total; if (dc.rank != null) members = { ts: Date.now(), total: dc.total, rank: dc.rank }; }
    } catch (e) { /* datacenter 失败则继续走新浪/同花顺 */ }
    // 东财 clist 被封时（rank 拿不到）：① 板块名映射新浪节点算名次 ② 再退同花顺详情页（自带降序序号）
    if (!members || members.rank == null) {
      try {
        if (!SINA_MAP.ts || Date.now() - SINA_MAP.ts > 10 * 60 * 1000) await buildSinaBoardMap();
        const node = SINA_MAP.byName.get(normBoardName(r.f14));
        if (node) {
          const sym = (secid.startsWith('1.') ? 'sh' : 'sz') + code;
          const c = await getBoardConstituents(node);
          const idx = c.stocks.findIndex(s => s.symbol === sym);
          if (idx >= 0 || c.total) members = { ts: Date.now(), total: c.total || c.stocks.length, rank: idx >= 0 ? idx + 1 : null };
        }
      } catch (e2) { /* 尽力而为 */ }
      if (!members || members.rank == null) {
        try {
          await thsBoardMap();
          const ths = THS_BOARD_MAP.byName.get(normBoardName(r.f14));
          if (ths) {
            const rk = await thsBoardRanking(ths, type);
            const rr = rk.ranks.get(code);
            if (rr != null || rk.size) members = { ts: Date.now(), total: rk.size || null, rank: rr != null ? rr : null };
          }
        } catch (e3) { /* 尽力而为 */ }
      }
    }
    return {
      code: r.f12, name: r.f14, type, typeLabel: type, pct: +r.f3,
      count: dcCount || (members && members.total) || null,
      rank: members ? members.rank : null,
      leader: r.f128 ? { code: r.f140, name: r.f128, pct: parseFloat(r.f136) } : null,
      source: 'eastmoney'
    };
  });
  const ORDER = { 行业: 0, 概念: 1, 地域: 2, 风格: 3 };
  return results.filter(Boolean).sort((a, b) =>
    (ORDER[a.type] == null ? 9 : ORDER[a.type]) - (ORDER[b.type] == null ? 9 : ORDER[b.type]) ||
    (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
}

async function fetchStockBoards(secid) {
  const cached = STOCK_BOARDS_CACHE.get(secid);
  if (cached && Date.now() - cached.ts < 30000) return cached.list;
  let list = [];
  try { list = await fetchEmStockBoards(secid); }
  catch (e) { console.log('[em-boards] 主源失败，回退新浪：' + e.message); }
  if (!list.length) {
    try { list = await fetchDcStockBoards(secid); }
    catch (e) { console.log('[dc-boards] 反查失败：' + e.message); }
  }
  if (!list.length) {
    try { list = await fetchSinaStockBoards(secid); } catch (e) { /* 返回空 */ }
  }
  STOCK_BOARDS_CACHE.set(secid, { ts: Date.now(), list });
  return list;
}

// 新浪回退路径（原实现）：资料页概念链接 + 行业名 + 地域，逐个板块查成分股算排名
async function fetchSinaStockBoards(secid) {
  const cached = STOCK_BOARDS_CACHE.get(secid);
  if (cached && Date.now() - cached.ts < 15000) return cached.list;
  const list = [];
  try {
    if (!SINA_MAP.ts || Date.now() - SINA_MAP.ts > 10 * 60 * 1000) await buildSinaBoardMap();
    const { boards, sym } = await getStockBoardsRaw(secid);
    const results = await mapLimit(boards, 4, async (b) => {
      const info = SINA_MAP.byNode.get(b.node);
      if (!info) return null;
      let rank = null, total = info.count;
      try {
        const c = await getBoardConstituents(b.node);
        total = c.total || info.count;
        const idx = c.stocks.findIndex(s => s.symbol === sym);
        if (idx >= 0) rank = idx + 1;
      } catch (e) {}
      return {
        code: b.node, name: info.name, type: b.type, typeLabel: b.type,
        pct: info.pct, count: total, rank,
        leader: (info.leader && info.leader.name) ? info.leader : null
      };
    });
    list.push(...results.filter(Boolean));
    list.sort((a, b) => (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
  } catch (e) { /* 降级返回空/旧缓存 */ }
  STOCK_BOARDS_CACHE.set(secid, { ts: Date.now(), list });
  return list;
}

// ===== datacenter 反查兜底：个股 → 所属板块（RPT_BOARD_CONSTITUENT 按 SECURITY_CODE 过滤）=====
// push2 熔断（slist 不可用）或北交所股票（新浪资料页无 68/4/8/92 开头代码）时使用：
// 一条请求拿回该股全部所属板块（BK 代码 + 类型 1=地域 2=行业 3=概念 4=风格 + 板块内总家数），
// 涨跌幅/领涨股从 .sectors-cache.json（板块列表缓存）按 BK 补齐，名次复用 dcBoardRank（腾讯行情自算）。
const DC_STOCK_BOARD_CACHE = new Map();   // code -> { ts, list }（6h，板块归属几乎不变）
const DC_SB_TYPE = { '1': '地域', '2': '行业', '3': '概念', '4': '风格' };
async function fetchDcStockBoards(secid) {
  const code = secid.split('.')[1];
  const cached = DC_STOCK_BOARD_CACHE.get(code);
  if (cached && Date.now() - cached.ts < 6 * 3600 * 1000) return cached.list;
  const hdr = { 'User-Agent': UA['User-Agent'], Referer: 'https://data.eastmoney.com/' };
  const url = 'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_BOARD_CONSTITUENT'
    + '&columns=BOARD_NAME,BOARD_CODE_BK,BOARD_TYPE_NEW,TOTAL_COUNT&pageSize=100&pageNumber=1'
    + `&filter=${encodeURIComponent(`(SECURITY_CODE="${code}")`)}`;
  const j = await dcGet(url, hdr);
  const rows = (j.result && j.result.data) || [];
  if (!rows.length) throw new Error('dc 反查无板块记录');
  // 板块列表缓存（.sectors-cache.json）按 BK 补涨跌幅/领涨股，零额外请求
  const sectorMap = new Map();
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, '.sectors-cache.json'), 'utf8'));
    for (const t of Object.keys(meta)) for (const m of (meta[t].list || [])) sectorMap.set(m.code, m);
  } catch (e) { /* 无缓存文件则跳过，字段留空 */ }
  const list = rows.map(r => {
    const bk = r.BOARD_CODE_BK || ('BK' + String(r.BOARD_CODE || '').padStart(4, '0'));
    const t = DC_SB_TYPE[String(r.BOARD_TYPE_NEW)] || '板块';
    const s = sectorMap.get(bk) || {};
    return {
      code: bk, name: r.BOARD_NAME, type: t, typeLabel: t,
      pct: (s.pct != null) ? s.pct : null,
      count: r.TOTAL_COUNT || s.count || null,
      rank: null, leader: (s.leader && s.leader.name) ? s.leader : null
    };
  });
  // 名次：复用 dcBoardRank（板块成分 ≤400 家才拉腾讯行情，结果 60s 共享缓存），并发 3、最多补 16 个板块
  const enrich = list.filter(b => b.count && b.count <= 400).slice(0, 16);
  await mapLimit(enrich, 3, async b => {
    try {
      const rk = await dcBoardRank(b.code, code);
      if (rk) { b.rank = rk.rank; if (b.count == null) b.count = rk.total; }
    } catch (e) { /* 尽力而为 */ }
  });
  list.sort((a, b) => (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
  DC_STOCK_BOARD_CACHE.set(code, { ts: Date.now(), list });
  return list;
}

app.get('/api/stock-boards', async (req, res) => {
  const { secid = '' } = req.query;
  if (!secid || !secid.includes('.')) return res.json({ code: 1, msg: '缺少 secid', list: [] });
  try {
    const list = await fetchStockBoards(secid);
    res.json({ code: 0, list });
  } catch (e) { res.json({ code: 1, msg: e.message, list: [] }); }
});

// 底部「板块」面板：返回某类型板块列表（名称/涨跌幅/领涨股/家数）
// 板块列表本地推算兜底：东财 clist 全断时（push2 常被 WAF 拦），用「已预热的成分股缓存
// + 全市场行情骨架（每小时刷新）」现算板块涨跌幅（流通市值加权）/ 涨跌家数 / 成交额，
// 保证 554 个概念板块完整、家数列不为 --、下钻仍是 BKxxxx 可点。纯内存计算，毫秒级、零外部依赖。
function sectorsFromLocal(type) {
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, '.sectors-cache.json'), 'utf8')); } catch (e) { return null; }
  const src = (meta[type] && meta[type].list) || [];
  if (!src.length) return null;
  const px = new Map();   // code -> { pct, amount, cap, name }
  for (const [, e] of LIST_SKELETON) {
    for (const [code, row] of e.rows) {
      if (px.has(code)) continue;
      const p = parseFloat(row.f3);
      if (isNaN(p)) continue;
      px.set(code, { pct: p, amount: parseFloat(row.f6) || 0, cap: parseFloat(row.f21) || 0, name: row.f14 });
    }
  }
  if (!px.size) return null;
  const typeLabel = type === 'region' ? '地域' : type === 'industry' ? '行业' : '概念';
  const list = [];
  for (const m of src) {
    const c = ssCacheMem[m.code];
    if (!c || !c.list || !c.list.length) continue;
    let up = 0, flat = 0, down = 0, wsum = 0, wcap = 0, amt = 0, leader = null;
    for (const s of c.list) {
      const q = px.get(s.code);
      const p = q ? q.pct : (typeof s.pct === 'number' ? s.pct : null);
      if (p == null) continue;
      if (p > 0) up++; else if (p < 0) down++; else flat++;
      if (q) amt += q.amount;
      if (q && q.cap > 0) { wsum += p * q.cap; wcap += q.cap; }
      if (!leader || p > leader.pct) leader = { name: (q && q.name) || s.name, pct: p };
    }
    const count = up + flat + down;
    if (!count) continue;
    list.push({
      code: m.code, name: m.name, type, typeLabel,
      pct: wcap > 0 ? +(wsum / wcap).toFixed(2) : null,
      count, up, flat, down, amount: amt, leader
    });
  }
  if (list.length < 20) return null;
  list.sort((a, b) => (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
  return list;
}

app.get('/api/sectors', async (req, res) => {
  const { type = 'industry' } = req.query;
  // ① 优先东财 clist：带 上涨/平盘/下跌家数 + 领涨股，code 为 BKxxxx 可直接下钻成分股
  //    clist 单页上限 100，pz>100 无效 → 必须按 pn 翻页拉全（概念 1381 个 = 14 页）
  //    成功结果落盘缓存：东财抖动时（时好时坏）仍能返回完整的 BK 列表，而不是退化到新浪源
  //    （退化会导致 code 从 BKxxxx 变成 gn_xxx/diyu_xxx，家数列变 --、下钻行为不一致）
  const emFs = type === 'concept' ? 'm:90+t:3+f:!50' : type === 'region' ? 'm:90+t:1+f:!50' : 'm:90+t:2+f:!50';
  const SECTORS_CACHE_FILE = path.join(CACHE_DIR, '.sectors-cache.json');
  try {
    const first = await fetchEmJson(emClistPath(emFs, 1, 'f3,f12,f14,f104,f105,f106,f128,f136'));
    const total = (first.data && first.data.total) || 0;
    const restPns = [];
    for (let pn = 2; pn <= Math.min(Math.ceil(total / 100), 20); pn++) restPns.push(pn);
    const rest = (await Promise.all(restPns.map(async pn => {
      try {
        const q = await fetchEmJson(emClistPath(emFs, pn, 'f3,f12,f14,f104,f105,f106,f128,f136'));
        return (q.data && q.data.diff) || [];
      } catch (e) { return []; }
    }))).flat();
    const diff = [...((first.data && first.data.diff) || []), ...rest].filter(x => x && x.f12);
    if (diff.length) {
      const list = diff.map(x => {
        const up = (x.f104 != null && x.f104 !== '-') ? x.f104 : null;
        const flat = (x.f105 != null && x.f105 !== '-') ? x.f105 : null;
        const down = (x.f106 != null && x.f106 !== '-') ? x.f106 : null;
        return {
          code: x.f12, name: x.f14, type, typeLabel: type === 'region' ? '地域' : type === 'industry' ? '行业' : '概念',
          pct: (x.f3 != null && x.f3 !== '-') ? x.f3 : null,
          count: (up != null && flat != null && down != null) ? up + flat + down : null,
          up, flat, down,
          leader: x.f128 ? { name: x.f128, pct: (x.f136 != null && x.f136 !== '-') ? x.f136 : null } : null
        };
      });
      list.sort((a, b) => (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
      try {   // 原子落盘：东财下次抖动时从这里秒回
        const raw = fs.readFileSync(SECTORS_CACHE_FILE, 'utf8');
        const cache = JSON.parse(raw);
        cache[type] = { ts: Date.now(), list };
        fs.writeFileSync(SECTORS_CACHE_FILE, JSON.stringify(cache));
      } catch (e) {
        try { fs.writeFileSync(SECTORS_CACHE_FILE, JSON.stringify({ [type]: { ts: Date.now(), list } })); } catch (e2) {}
      }
      list.forEach(x => EM_BOARD_TYPES.names.set(x.code, x.name));   // 供 BK 下钻新浪回落匹配名称
      return res.json({ code: 0, list, source: 'eastmoney' });
    }
  } catch (e) { /* 东财失败 → 本地现算 / 磁盘缓存 / 新浪 */ }
  // ①′ 东财全断：本地成分股缓存 + 全市场骨架现算（家数、涨跌幅都是最新，不依赖任何外部接口）
  try {
    const local = sectorsFromLocal(type);
    if (local) return res.json({ code: 0, list: local, source: 'local-calc' });
  } catch (e) { /* 无成分股缓存则跳过 */ }
  // ② 东财抖动：读上次成功拉全的磁盘缓存（12 小时内有效），保持 BK 代码与家数列完整
  try {
    const cache = JSON.parse(fs.readFileSync(SECTORS_CACHE_FILE, 'utf8'));
    const c = cache[type];
    if (c && c.list && c.list.length && Date.now() - c.ts < 12 * 3600 * 1000) {
      return res.json({ code: 0, list: c.list, source: 'em-cache', cachedAt: c.ts, cachedAge: Math.round((Date.now() - c.ts) / 60000) });
    }
  } catch (e) { /* 无缓存文件 */ }
  // ③ 回落新浪（无涨跌家数，up/flat/down 置 null，前端显示 --）
  try {
    if (!SINA_MAP.ts || Date.now() - SINA_MAP.ts > 10 * 60 * 1000) await buildSinaBoardMap();
    const prefix = type === 'concept' ? 'gn_' : type === 'region' ? 'diyu_' : 'hangye_';
    const typeLabel = type === 'region' ? '地域' : type === 'industry' ? '行业' : '概念';
    const list = [];
    for (const [node, info] of SINA_MAP.byNode) {
      if (node.startsWith(prefix)) {
        list.push({
          code: node, name: info.name, type, typeLabel,
          pct: info.pct, count: info.count,
          up: null, flat: null, down: null,
          leader: (info.leader && info.leader.name) ? info.leader : null
        });
      }
    }
    list.sort((a, b) => (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
    res.json({ code: 0, list, source: 'sina' });
  } catch (e) { res.json({ code: 1, msg: e.message, list: [] }); }
});

// 板块下钻：返回板块成分股（代码/名称/现价/涨跌幅/成交额/节点）
// 统一过滤：剔除退市股（名称含「退」）与无数据死行（现价空/0/负，长期停牌未定价），
// 否则成分股表里会出现一排 0.00 / -- 的僵尸行（用户视角即「退市股票的数据」）
const sectorStockFilter = arr => arr.filter(s => {
  if (/退/.test(s.name || '')) return false;
  if (s.code && DEAD_STOCKS.has(String(s.code))) return false;   // 摘牌名单（合并/换股退市的老股）
  const p = typeof s.price === 'number' ? s.price : parseFloat(s.price);
  return !(p == null || isNaN(p) || p <= 0);
});

async function sinaSectorStocks(node) {
  const { stocks, total, partial } = await getBoardConstituents(node);
  // 没有时点报价的证券仍属于板块。保持空值，交给现有报价回填。
  const list = stocks.filter(row => !DEAD_STOCKS.has(String(row.code)) && !/退/.test(row.name || ''))
    .map(({ code, name, symbol, trade, changepercent, amount }) => {
      const price = Number(trade);
      const pct = changepercent == null || changepercent === '' ? NaN : Number(changepercent);
      const priced = Number.isFinite(price) && price > 0;
      return { code, name, symbol, amount, price: priced ? price : null,
        pct: priced && Number.isFinite(pct) ? pct : null };
    });
  if (partial && !list.length) throw new Error('板块成分股加载失败，请稍后重试');
  return { list, total: partial ? total : list.length, partial };
}

// 东财板块名 → 新浪板块节点匹配：精确 → 双向前缀（影视概念→影视音像）→ 双向包含（取新浪名最短者）
function matchSinaNode(bkName) {
  const n = normBoardName(bkName);
  if (!n) return null;
  if (SINA_MAP.byName.has(n)) return SINA_MAP.byName.get(n);
  for (const [sn, node] of SINA_MAP.byName) {
    if (sn.startsWith(n) || n.startsWith(sn)) return node;
  }
  let best = null;
  for (const [sn, node] of SINA_MAP.byName) {
    if (sn.includes(n) || n.includes(sn)) {
      if (!best || sn.length < best[0].length) best = [sn, node];
    }
  }
  return best ? best[1] : null;
}

// datacenter 兜底：push2(clist) 被 WAF 拦截时，板块成分股从 RPT_BOARD_CONSTITUENT 拿代码名单，
// 名称/现价/涨跌幅/成交额用腾讯批量行情补齐（qt.gtimg 长期稳定）。按涨跌幅降序对齐 clist 口径。
async function dcBoardStocks(bk) {
  const info = await dcBoardInfo(bk, true);
  if (!info.list || !info.list.length) throw new Error('dc empty');
  const chunks = [];
  for (let i = 0; i < info.list.length; i += 60) chunks.push(info.list.slice(i, i + 60));
  const stocks = [];
  await mapLimit(chunks, 4, async ch => {
    try {
      const q = await fetchTencent(ch.map(c => toTxSymbol(codeSecid(c))));
      for (const c of ch) {
        const d = q[c];
        if (!d) continue;
        stocks.push({ code: c, name: d.name, symbol: toTxSymbol(codeSecid(c)), price: d.price, pct: d.pct, amount: d.amount });
      }
    } catch (e) { /* 单批失败忽略，拿到的部分仍可用 */ }
  });
  const kept = sectorStockFilter(stocks);
  if (!kept.length) throw new Error('dc stocks empty');
  kept.sort((a, b) => (b.pct == null ? -Infinity : b.pct) - (a.pct == null ? -Infinity : a.pct));
  return { total: info.count || kept.length, list: kept };
}

// 成分股磁盘缓存：东财成功拉到过的板块，之后东财再挂也能从缓存返回
// （新浪板块覆盖远小于东财概念，如「影视概念」在新浪无对齐板块，缓存是唯一可靠兜底）
// 内存态 + 防抖落盘：并发预热 500+ 板块时避免「读-改-写」竞争丢条目（旧实现每次都要读整个文件）
const SS_CACHE_FILE = path.join(CACHE_DIR, '.sector-stocks-cache.json');
const ssCacheMem = (() => {
  try {
    const o = JSON.parse(fs.readFileSync(SS_CACHE_FILE, 'utf8'));
    console.log(`[sector-stocks] 载入 ${Object.keys(o).length} 个板块成分股缓存`);
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
})();
let ssWriteTimer = null;
function ssFlush() {
  ssWriteTimer = null;
  try { fs.writeFileSync(SS_CACHE_FILE, JSON.stringify(ssCacheMem)); } catch (e) { /* 忽略写失败 */ }
}
const readSsCache = () => ssCacheMem;
const writeSsCache = (bk, data) => {
  ssCacheMem[bk] = { ts: Date.now(), ...data };
  if (!ssWriteTimer) ssWriteTimer = setTimeout(ssFlush, 1500);
};
process.on('exit', () => { if (ssWriteTimer) { clearTimeout(ssWriteTimer); ssFlush(); } });

// 板块成分股实时抓取（缓存未命中时走这里）：东财 push2 → 东财 datacenter → 新浪名称匹配
// 每一级成功都写缓存，缓存命中后本函数只在后台刷新时调用
async function fetchBoardLive(bk) {
  // ① 东财 push2 clist（含实时行情，最快路径）
  try {
    const list = [];
    let total = 0;
    for (let pn = 1; pn <= 10; pn++) {
      const q = await fetchEmJson(emClistPath('b:' + bk, pn, 'f2,f3,f6,f12,f13,f14'));
      const d = q.data || {};
      total = d.total || total;
      const rows = d.diff || [];
      rows.forEach(x => {
        const c = String(x.f12);
        const mkt = x.f13 === 1 ? 'sh' : (/^(4|8|92)/.test(c) ? 'bj' : 'sz');
        list.push({ code: c, name: x.f14, symbol: mkt + c, price: x.f2, pct: x.f3, amount: x.f6 });
      });
      if (rows.length < 100) break;
    }
    const kept = sectorStockFilter(list);
    if (kept.length) {
      writeSsCache(bk, { list: kept, total: total || kept.length });
      return { list: kept, total: total || kept.length, source: 'eastmoney' };
    }
  } catch (e) { /* push2 被 WAF 拦截时极常见 → 下一级 */ }
  // ② datacenter：push2 全线不可达时的实时来源（成员名单 + 腾讯批量行情）
  try {
    const dc = await dcBoardStocks(bk);
    writeSsCache(bk, { list: dc.list, total: dc.total });
    return { list: dc.list, total: dc.total, source: 'eastmoney-dc' };
  } catch (e) { /* datacenter 也失败 → 新浪 */ }
  // ③ 新浪名称回落（BK 名称来自 EM_BOARD_TYPES / 板块列表缓存）
  const bkName = EM_BOARD_TYPES.names.get(bk) || '';
  const sinaNode = matchSinaNode(bkName);
  if (sinaNode) {
    const result = await sinaSectorStocks(sinaNode);
    if (result.list.length) {
      if (!result.partial) writeSsCache(bk, { list: result.list, total: result.total });
      return { ...result, source: 'sina-fallback' };
    }
  }
  const err = new Error(bkName ? '板块成分股加载失败（东财与新浪均不可达），请稍后重试'
    : `板块「${bk || '未知'}」暂无可用数据源，请稍后重试`);
  err.friendly = true;
  throw err;
}

// 后台静默刷新中的板块（防止同一板块并发重刷）
const SS_REFRESHING = new Set();
const BOARD_CACHE_TTL = 30 * 60 * 1000;   // 30 分钟内直接吃缓存，超过则后台刷新（名单变化很慢）

app.get('/api/sector-stocks', async (req, res) => {
  const { node = '', fresh = '' } = req.query;
  if (!node) return res.json({ code: 1, msg: '缺少 node', list: [] });
  if (/^BK\d+$/i.test(node)) {
    const cc = readSsCache()[node];
    const hasCache = !!(cc && cc.list && cc.list.length);
    // ⓪ 缓存优先：全量预热后这里直接命中内存（<1ms），前端拿到名单后自己用 watchlistEx 补实时行情
    //    （成分股名单几天才变一次，价格字段只是兜底；名单超 30 分钟则后台静默刷新，不阻塞本次返回）
    if (hasCache && fresh !== '1') {
      const age = Date.now() - cc.ts;
      if (age > BOARD_CACHE_TTL && !SS_REFRESHING.has(node)) {
        SS_REFRESHING.add(node);
        fetchBoardLive(node).catch(() => {}).finally(() => SS_REFRESHING.delete(node));
      }
      return res.json({
        code: 0, total: cc.total || cc.list.length, list: cc.list,
        source: 'cache', cachedAge: Math.round(age / 60000)
      });
    }
    // ① 无缓存（或强制 fresh）→ 实时抓取
    try {
      const r = await fetchBoardLive(node);
      return res.json({ code: 0, total: r.total, list: r.list, source: r.source, partial: r.partial });
    } catch (e) {
      if (hasCache) {   // 实时失败但有旧缓存：宁可给旧数据也不给空表
        return res.json({ code: 0, total: cc.total || cc.list.length, list: cc.list, source: 'cache-stale', cachedAge: Math.round((Date.now() - cc.ts) / 60000) });
      }
      return res.json({ code: 1, msg: e.message, list: [] });
    }
  }
  // 新浪板块节点（gn_ / hangye_ / diyu_，来自底部「板块」面板）
  try {
    res.json({ code: 0, ...await sinaSectorStocks(node) });
  } catch (e) { res.json({ code: 1, msg: e.message, list: [] }); }
});

// 初始化板块数据源（后台构建）：新浪地图 10 分钟刷新；东财板块分类 1 小时刷新
// 启动时先从板块列表磁盘缓存恢复 BK→名称映射：东财挂时重启服务，下钻回落依然可用
// （否则重启后 EM_BOARD_TYPES.names 为空，东财又不可达时 BK 下钻直接报「无新浪对齐源」）
try {
  const sc = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, '.sectors-cache.json'), 'utf8'));
  let n = 0;
  for (const t of Object.keys(sc)) (sc[t].list || []).forEach(x => {
    if (/^BK\d+$/i.test(x.code || '') && x.name && !EM_BOARD_TYPES.names.has(x.code)) { EM_BOARD_TYPES.names.set(x.code, x.name); n++; }
  });
  if (n) console.log(`[em-boards] 从板块缓存恢复 ${n} 个 BK 名称映射`);
} catch (e) { /* 无缓存文件 */ }




// 地域（地区）映射：主数据来自东财批量 ulist 的 f102（前端主读，与行业 f100 同源，稳定可靠），
// 彻底替代此前全市场 124 页 clist 扫描在启动抖动时整体失败、地域全空的脆弱方案。
// 此处仅保留一份轻量磁盘缓存（此前显示过的股票可秒显），由前端 ulist 数据驱动，不再发额外网络请求。
const REGION_FILE = path.join(CACHE_DIR, 'region_cache.json');
const regionCache = { map: new Map(), ts: 0 };

function loadRegionCacheFile() {
  try {
    const raw = fs.readFileSync(REGION_FILE, 'utf8');
    const obj = JSON.parse(raw);
    if (obj && obj.map) {
      regionCache.map = new Map(Object.entries(obj.map));
      regionCache.ts = obj.ts || 0;
      console.log(`[region] 从磁盘缓存载入 ${regionCache.map.size} 条地域映射`);
    }
  } catch (e) { /* 无缓存文件，冷启动走前端 ulist 按需解析 */ }
}

// 批量实时盘口：供自选股展开视图补齐买价/卖价/内盘/地区列。
// 买一/卖一(腾讯五档) + 内盘/外盘(东财 f49 优先，腾讯 f8/f7 回退) + 地区(磁盘缓存)。
// 现量(现手)改由批量 /api/ulist 的 f59 提供（自带腾讯回退），不再单独请求。
// ===== 自选股「超宽行情表」扩展数据（左侧栏目组）=====
// 目标：一次请求把左侧列表新增的 100+ 列尽量补上真实数据，而不是一堆 '--'。
//   ① 东财 ulist.np/get 批量实时字段：市值/股本/估值/资金流/行业地域
//   ② 东财 F10 财务报表批量（资产负债 / 利润 / 现金流 / 主要指标）+ 股东人数：支持 SECURITY_CODE in (...) 一次多股
//   ③ 日K 派生：多周期涨幅、连涨天、年振幅、距5日线、形态、贝塔（对比上证指数）
//   ④ 腾讯五档批量：委买/委卖总量、未匹配量、买一/卖一、内外盘
// 缓存分层：财务 30min、K线 5min、指数K线 30min；实时字段每次取新。任一步失败都降级为 null，前端显示 '--'。
const WLX_QUOTE_FIELDS = [
  'f2','f3','f4','f5','f6','f7','f8','f9','f10','f11','f12','f13','f14','f15','f16','f17','f18',
  'f20','f21','f22','f23','f24','f25','f26','f33','f34','f35','f38','f39','f59','f62','f66','f69',
  'f72','f75','f78','f81','f84','f87','f100','f102','f103','f109','f110','f112','f113','f114','f115',
  'f124','f127','f129','f130','f131','f148','f149','f152','f160','f184'
].join(',');

const WLX_FIN_REPORTS = [
  { key: 'main', name: 'RPT_F10_FINANCE_MAINFINADATA', sort: 'REPORT_DATE',
    columns: 'SECURITY_CODE,REPORT_DATE,REPORT_DATE_NAME,NOTICE_DATE,EPSJB,BPS,MGZBGJ,MGWFPLR,MGJYXJJE,ROEJQ,XSJLL,XSMLL,ZCFZL,STAFF_NUM,RDEXPEND,TOTAL_SHARE,A_FREE_SHARE,TOTALOPERATEREVE,PARENTNETPROFIT,TOTALOPERATEREVETZ,PARENTNETPROFITTZ' },
  { key: 'bal', name: 'RPT_F10_FINANCE_GBALANCE', sort: 'REPORT_DATE',
    columns: 'SECURITY_CODE,REPORT_DATE,NOTICE_DATE,TOTAL_ASSETS,TOTAL_CURRENT_ASSETS,TOTAL_CURRENT_LIAB,TOTAL_LIABILITIES,TOTAL_EQUITY,TOTAL_PARENT_EQUITY,MINORITY_EQUITY,FIXED_ASSET,INTANGIBLE_ASSET,MONETARYFUNDS,INVENTORY,ACCOUNTS_RECE,CONTRACT_LIAB,CAPITAL_RESERVE,UNASSIGN_RPOFIT,SHARE_CAPITAL' },
  { key: 'inc', name: 'RPT_F10_FINANCE_GINCOME', sort: 'REPORT_DATE',
    columns: 'SECURITY_CODE,REPORT_DATE,TOTAL_OPERATE_INCOME,OPERATE_COST,OPERATE_PROFIT,INVEST_INCOME,TOTAL_PROFIT,INCOME_TAX,NETPROFIT,PARENT_NETPROFIT,DEDUCT_PARENT_NETPROFIT,RESEARCH_EXPENSE,BASIC_EPS' },
  { key: 'cash', name: 'RPT_F10_FINANCE_GCASHFLOW', sort: 'REPORT_DATE',
    columns: 'SECURITY_CODE,REPORT_DATE,NETCASH_OPERATE,NETCASH_INVEST,NETCASH_FINANCE,CCE_ADD,END_CCE' },
  // 备用：银行/保险等金融机构不在 F10 资产负债表，用东财「财务分析-资产负债」简表补齐
  { key: 'dmskBal', name: 'RPT_DMSK_FN_BALANCE', sort: 'REPORT_DATE',
    columns: 'SECURITY_CODE,REPORT_DATE,TOTAL_ASSETS,FIXED_ASSET,MONETARYFUNDS,ACCOUNTS_RECE,INVENTORY,TOTAL_LIABILITIES,TOTAL_EQUITY,DEBT_ASSET_RATIO' },
  // 公司概况：上市日期 + 证监会行业（ulist f26/f100 限流时兜底）
  { key: 'org', name: 'RPT_F10_BASIC_ORGINFO', sort: 'SECURITY_CODE',
    columns: 'SECURITY_CODE,LISTING_DATE,BOARD_NAME_LEVEL' },
  { key: 'holder', name: 'RPT_HOLDERNUMLATEST', sort: 'END_DATE',
    columns: 'SECURITY_CODE,END_DATE,HOLDER_NUM,AVG_HOLD_NUM,AVG_MARKET_CAP,HOLDER_NUM_RATIO' }
];
const WLX_FIN_CACHE = new Map();   // codesKey -> { ts, map: {code: {main,bal,inc,cash,holder}} }
const WLX_KL_CACHE = new Map();    // secid -> { ts, rows }
const WLX_IDX_CACHE = { ts: 0, rows: [] };
const WLX_FF_CACHE = new Map();    // secid -> { ts, ff|null } 资金流当日快照（60s）
const WLX_BOARD_INFO_CACHE = new Map(); // secid -> { ts, info|null } 行业/地域/概念（24h，静态）

async function wlxFetchReport(rep, codes) {
  const filter = `(SECURITY_CODE in (${codes.map(c => '"' + c.replace(/[^\w]/g, '') + '"').join(',')}))`;
  const pageSize = Math.min(500, codes.length * 3 + 12);
  const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=${rep.name}`
    + `&columns=${encodeURIComponent(rep.columns)}&filter=${encodeURIComponent(filter)}`
    + `&pageNumber=1&pageSize=${pageSize}&sortColumns=${rep.sort}&sortTypes=-1&source=WEB&client=WEB`;
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(9000) });
  const j = await r.json();
  const out = {};
  // 已按报告期倒序，同代码取第一条即最新一期；同时保留历史行用于「只在半年报披露」的字段回退
  for (const row of (j.result && j.result.data) || []) {
    const c = row.SECURITY_CODE;
    if (!c) continue;
    if (!out[c]) out[c] = { ...row, __rows: [] };
    out[c].__rows.push({ ...row });
  }
  return out;
}

async function wlxFinancials(codes) {
  const key = codes.slice().sort().join(',');
  const hit = WLX_FIN_CACHE.get(key);
  if (hit && Date.now() - hit.ts < 30 * 60 * 1000) return hit.map;
  const map = {};
  codes.forEach(c => { map[c] = {}; });
  const results = await Promise.all(WLX_FIN_REPORTS.map(async rep => {
    try { return [rep.key, await wlxFetchReport(rep, codes)]; }
    catch (e) { return [rep.key, {}]; }
  }));
  for (const [repKey, byCode] of results) {
    for (const [c, row] of Object.entries(byCode)) {
      if (!map[c]) map[c] = {};
      map[c][repKey] = row;
    }
  }
  WLX_FIN_CACHE.set(key, { ts: Date.now(), map });
  return map;
}

// 股息率兜底：datacenter 分红明细报表（近 12 个月已实施除权的每股税前派息合计 / 现价）。
// 返回 { code: 近12月每股派息合计(元) }；日缓存（分红事件低频）。
const WLX_DIV_CACHE = new Map();   // 'c1,c2' -> { ts, map }
async function wlxDividends(codes) {
  const key = codes.slice().sort().join(',');
  const hit = WLX_DIV_CACHE.get(key);
  if (hit && Date.now() - hit.ts < 24 * 3600 * 1000) return hit.map;
  const map = {};
  try {
    const since = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const filter = `(SECURITY_CODE in (${codes.map(c => '"' + c.replace(/[^\w]/g, '') + '"').join(',')}))`
      + `(EX_DIVIDEND_DATE>=\'${since}\')`;
    const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_SHAREBONUS_DET`
      + `&columns=SECURITY_CODE,EX_DIVIDEND_DATE,PRETAX_BONUS_RMB,ASSIGN_PROGRESS`
      + `&filter=${encodeURIComponent(filter)}&pageNumber=1&pageSize=${codes.length * 6 + 12}`
      + `&sortColumns=EX_DIVIDEND_DATE&sortTypes=-1&source=WEB&client=WEB`;
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(9000) });
    const j = await r.json();
    const today = new Date().toISOString().slice(0, 10);
    for (const row of (j.result && j.result.data) || []) {
      const c = row.SECURITY_CODE, ex = wlxDate(row.EX_DIVIDEND_DATE);
      // 只计已除权（<= 今日）的实施分配；预案/未除权不计
      if (!c || !ex || ex > today) continue;
      const per = wlxNum(row.PRETAX_BONUS_RMB);
      if (per == null) continue;
      map[c] = (map[c] || 0) + per / 10;   // 报表口径为「每10股派息额」，换算为每股
    }
  } catch (e) { /* 降级：空 map */ }
  WLX_DIV_CACHE.set(key, { ts: Date.now(), map });
  return map;
}

// 昨成交额兜底：东财 push2his 被封时日K走腾讯/新浪（无成交额），改用雪球日K补昨日 amount。
// 返回 { code: 昨日成交额(元) }；30min 缓存。
const WLX_XQAMT_CACHE = new Map();   // code -> { ts, prevAmount|null }
async function wlxXqAmounts(codes) {
  const now = Date.now(), out = {};
  const missing = codes.filter(c => {
    const h = WLX_XQAMT_CACHE.get(c);
    if (h && now - h.ts < 30 * 60 * 1000) { if (h.prevAmount != null) out[c] = h.prevAmount; return false; }
    return true;
  });
  if (missing.length) {
    const jar = await xqCookie().catch(() => '');
    await mapLimit(missing, 4, async code => {
      let prevAmount = null;
      try {
        const sym = (/^(4|8|92)/.test(code) ? 'BJ' : (/^(6)/.test(code) ? 'SH' : 'SZ')) + code;
        const url = `https://stock.xueqiu.com/v5/stock/chart/kline.json?symbol=${sym}&begin=${Date.now()}&period=day&type=before&count=-3&indicator=kline`;
        const r = await fetch(url, { headers: { 'User-Agent': UA['User-Agent'], Cookie: jar, Referer: 'https://xueqiu.com/' }, signal: AbortSignal.timeout(8000) });
        const j = await r.json();
        const col = j.data && j.data.column, items = j.data && j.data.item;
        const ai = col ? col.indexOf('amount') : -1;
        if (ai >= 0 && Array.isArray(items) && items.length >= 2) {
          const v = items[items.length - 2][ai];   // 倒数第 2 根 = 上一交易日
          if (Number.isFinite(v) && v > 0) prevAmount = v;
        }
      } catch (e) { /* 降级 */ }
      WLX_XQAMT_CACHE.set(code, { ts: now, prevAmount });
      if (prevAmount != null) out[code] = prevAmount;
    });
  }
  return out;
}

// 发行类型 / H股本兜底：东财 emweb F10（该域名未被 TLS 封禁）。
// CompanySurvey.fxxg.ISSUE_WAY = 发行类型（战略配售/网上定价...）；
// CapitalStockStructure.gbjg[0].H_FREE_SHARE = H 股流通数。内容静态 → 24h 缓存。
const WLX_EM_CACHE = new Map();   // code -> { ts, info|null }
async function wlxEmwebInfo(secid) {
  const code = secid.split('.')[1];
  const hit = WLX_EM_CACHE.get(code);
  if (hit && Date.now() - hit.ts < 24 * 3600 * 1000) return hit.info;
  const info = {};
  const [mkt, cd] = secid.split('.');
  const emCode = (mkt === '1' ? 'SH' : (/^(4|8|92)/.test(cd) ? 'BJ' : 'SZ')) + cd;
  const mk = path => `https://emweb.securities.eastmoney.com/PC_HSF10/${path}/PageAjax?code=${emCode}`;
  const [cs, cap] = await Promise.all([
    fetch(mk('CompanySurvey'), { headers: { 'User-Agent': UA['User-Agent'], Referer: 'https://emweb.securities.eastmoney.com/' }, signal: AbortSignal.timeout(8000) })
      .then(r => r.json()).catch(() => null),
    fetch(mk('CapitalStockStructure'), { headers: { 'User-Agent': UA['User-Agent'], Referer: 'https://emweb.securities.eastmoney.com/' }, signal: AbortSignal.timeout(8000) })
      .then(r => r.json()).catch(() => null)
  ]);
  if (cs && cs.fxxg && cs.fxxg[0] && cs.fxxg[0].ISSUE_WAY) info.issueType = cs.fxxg[0].ISSUE_WAY;
  if (cap && cap.gbjg && cap.gbjg[0]) {
    const h = wlxNum(cap.gbjg[0].H_FREE_SHARE);
    if (h != null && h > 0) info.hShares = h;
  }
  WLX_EM_CACHE.set(code, { ts: Date.now(), info });
  return info;
}

// 资金流兜底：ulist 被限流拿不到 f62/f66... 时，改用东财 fflow 日K端点（该端点不受 clist/ulist 限流影响）。
// 返回 { main, small, zl, dl, xl }（单位元，当日累计净流入）；pct 由调用方按成交额折算。
// 字段序（默认 fields2）：日期,主力,小单,中单,大单,超大单；校验关系 主力=大单+超大单 ✓
async function wlxFundFlow(secid) {
  const hit = WLX_FF_CACHE.get(secid);
  if (hit && Date.now() - hit.ts < 60 * 1000) return hit.ff;
  let ff = null;
  try {
    const j = await fetchPush2(`/api/qt/stock/fflow/kline/get?secid=${secid}&secid2=${secid}`
      + `&klt=101&lmt=1&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56`);
    const k = j && j.data && j.data.klines && j.data.klines[0];
    if (k) {
      const a = k.split(',');
      ff = { main: +a[1] || 0, small: +a[2] || 0, zl: +a[3] || 0, dl: +a[4] || 0, xl: +a[5] || 0 };
    }
  } catch (e) { /* 降级：返回 null */ }
  WLX_FF_CACHE.set(secid, { ts: Date.now(), ff });
  return ff;
}

// 资金流二级兜底：push2 集群整体被封时，改走 datacenter 大户资金报表（批量，一次拿全部）。
// 只含 主力/超大单/大单 净额（中单/小单无此报表）；当日收盘后更新，盘后口径。
const WLX_FF_DC_CACHE = new Map();   // code -> { ts, ff|null }（按代码缓存，避免全局缓存串码）
async function wlxFundFlowDc(codes) {
  const now = Date.now(), out = {};
  const missing = codes.filter(c => {
    const h = WLX_FF_DC_CACHE.get(c);
    if (h && now - h.ts < 60 * 1000) { out[c] = h.ff; return false; }
    return true;
  });
  if (missing.length) {
    try {
      const filter = `(SECURITY_CODE in (${missing.map(c => '"' + c.replace(/[^\w]/g, '') + '"').join(',')}))`;
      const cols = 'SECURITY_CODE,TRADE_DATE,PRIME_INFLOW,SUPERDEAL_INFLOW,SUPERDEAL_OUTFLOW,BIGDEAL_INFLOW,BIGDEAL_OUTFLOW';
      const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_DMSK_TS_STOCKNEW`
        + `&columns=${encodeURIComponent(cols)}&filter=${encodeURIComponent(filter)}`
        + `&pageNumber=1&pageSize=${missing.length * 2 + 8}&sortColumns=TRADE_DATE&sortTypes=-1&source=WEB&client=WEB`;
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(9000) });
      const j = await r.json();
      const net = (a, b) => { const x = wlxNum(a), y = wlxNum(b); return (x != null && y != null) ? x - y : null; };
      const fetched = {};
      for (const row of (j.result && j.result.data) || []) {
        const c = row.SECURITY_CODE;
        if (!c || fetched[c]) continue;   // 已按交易日倒序，取最新一期
        fetched[c] = {
          main: wlxNum(row.PRIME_INFLOW),
          xl: net(row.SUPERDEAL_INFLOW, row.SUPERDEAL_OUTFLOW),
          dl: net(row.BIGDEAL_INFLOW, row.BIGDEAL_OUTFLOW),
          zl: null, small: null, dcDate: String(row.TRADE_DATE || '').slice(0, 10)
        };
      }
      for (const c of missing) {
        const ff = fetched[c] || null;
        WLX_FF_DC_CACHE.set(c, { ts: now, ff });
        out[c] = ff;
      }
    } catch (e) {
      for (const c of missing) { WLX_FF_DC_CACHE.set(c, { ts: now, ff: null }); out[c] = null; }
    }
  }
  return out;
}

// 资金流三级兜底：新浪 MoneyFlow 历史成交分布（ssl_qsfx_lscjfb）。
// 独有价值：① 唯一免费含 中单(r2_net)/小单(r3_net) 净额的可用源（东财报表无此二列）；
//           ② 北交所（4/8/92 开头）也有数据，DC 报表对北交所返回空。
// 口径：r0=超大单 r1=大单 r2=中单 r3=小单，主力=超大+大；单位元。按代码缓存 60s。
const WLX_FF_SINA_CACHE = new Map();   // code -> { ts, ff|null }
async function wlxFundFlowSina(secid) {
  const code = secid.split('.')[1];
  const hit = WLX_FF_SINA_CACHE.get(code);
  if (hit && Date.now() - hit.ts < 60 * 1000) return hit.ff;
  let ff = null;
  try {
    const [mkt, cd] = secid.split('.');
    const sym = (mkt === '1' ? 'sh' : (/^(4|8|92)/.test(cd) ? 'bj' : 'sz')) + cd;
    const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_lscjfb?page=1&num=1&sort=opendate&asc=0&daima=${sym}`;
    const r = await fetch(url, { headers: { ...UA, Referer: 'https://finance.sina.com.cn/' }, signal: AbortSignal.timeout(8000) });
    const arr = JSON.parse(await r.text());
    const row = Array.isArray(arr) && arr[0];
    if (row && wlxNum(row.r3_net) != null) {   // 有小单净额才算有效响应（停牌股返回 0/空）
      const xl = wlxNum(row.r0_net), dl = wlxNum(row.r1_net);
      ff = {
        xl, dl,
        main: (xl != null && dl != null) ? xl + dl : null,
        zl: wlxNum(row.r2_net), small: wlxNum(row.r3_net),
        sinaDate: wlxDate(row.opendate)
      };
    }
  } catch (e) { /* 降级：返回 null */ }
  WLX_FF_SINA_CACHE.set(code, { ts: Date.now(), ff });
  return ff;
}

// 注册地址 → 省份（新浪资料页无地域板块，从公司资料页注册地址解析）
function regionFromAddr(addr) {
  if (!addr) return null;
  const provs = ['黑龙江', '内蒙古', '河北', '山西', '辽宁', '吉林', '江苏', '浙江', '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '海南', '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆', '北京', '上海', '天津', '重庆', '香港', '澳门', '台湾'];
  for (const p of provs) if (addr.includes(p)) return p;
  return null;
}

// 行业/地域/概念兜底：ulist f100/f102/f103 限流缺失时，解析新浪资料页（单请求，内容静态 → 缓存 24h）
async function wlxBoardsInfo(secid) {
  const hit = WLX_BOARD_INFO_CACHE.get(secid);
  if (hit && Date.now() - hit.ts < 24 * 3600 * 1000) return hit.info;
  let info = null;
  try {
    if (!SINA_MAP.ts || Date.now() - SINA_MAP.ts > 10 * 60 * 1000) await buildSinaBoardMap();
    const code = secid.split('.')[1];
    const corp = await fetchSinaGbk(`https://vip.stock.finance.sina.com.cn/corp/go.php/vCI_CorpOtherInfo/stockid/${code}/menu_num/5.phtml`, 'https://vip.stock.finance.sina.com.cn/');
    const concepts = [], regions = [];
    const seen = new Set();
    const re = /#(gn_[a-zA-Z0-9]+|diyu_[a-zA-Z0-9]+)/g;
    let m;
    while ((m = re.exec(corp))) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      const nodeInfo = SINA_MAP.byNode.get(m[1]);
      if (!nodeInfo) continue;
      if (m[1].startsWith('gn_')) concepts.push(nodeInfo.name);
      else regions.push(nodeInfo.name);
    }
    let industry = null;
    const ii = corp.indexOf('所属行业板块');
    if (ii >= 0) {
      const mm = /<td class="ct" align="center">([^<]+?)<\/td>/.exec(corp.slice(ii, ii + 900));
      if (mm) industry = mm[1].trim();
    }
    // 地域：menu_num=5 页无地域板块，再取公司资料页「注册地址」解析省份（同样 24h 缓存内）
    let region = regions[0] || null;
    if (!region) {
      try {
        const corp2 = await fetchSinaGbk(`https://vip.stock.finance.sina.com.cn/corp/go.php/vCI_CorpInfo/stockid/${code}.phtml`, 'https://vip.stock.finance.sina.com.cn/');
        const plain = corp2.replace(/<[^>]+>/g, '');
        // 页面里「注册地址：」与地址值之间有换行/制表符，需 \s* 跨白空匹配
        const am = /注册地址：\s*([\s\S]{4,90}?)\s*办公地址/.exec(plain)
          || /注册地址：\s*([^\n]{4,90})/.exec(plain);
        if (am) region = regionFromAddr(am[1]);
      } catch (e2) { /* 地域解析失败不影响行业/概念 */ }
    }
    info = { concepts: concepts.join(',') || null, region, industry };
  } catch (e) { /* 降级：返回 null（东财恢复后由 ulist 补上） */ }
  WLX_BOARD_INFO_CACHE.set(secid, { ts: Date.now(), info });
  return info;
}

// TTM 归母净利 = 上年年报 + 本期年初至今 − 上年同期；数据不全时不估算（返回 null）
function wlxTTMProfit(rows) {
  if (!Array.isArray(rows)) return null;
  const ytd = rows.find(r => wlxNum(r.PARENTNETPROFIT) != null);
  if (!ytd) return null;
  const d = String(ytd.REPORT_DATE || '').slice(0, 10);
  if (d.endsWith('12-31')) return wlxNum(ytd.PARENTNETPROFIT);
  const yy = +d.slice(0, 4), md = d.slice(5, 10);
  const rd = r => String(r.REPORT_DATE || '').slice(0, 10);
  const annual = rows.find(r => rd(r).startsWith(String(yy - 1)) && rd(r).endsWith('12-31'));
  const prevYtd = rows.find(r => rd(r).startsWith(String(yy - 1)) && rd(r).slice(5, 10) === md);
  const a = wlxNum(annual && annual.PARENTNETPROFIT), p = wlxNum(prevYtd && prevYtd.PARENTNETPROFIT), c = wlxNum(ytd.PARENTNETPROFIT);
  return (a != null && p != null && c != null) ? a + c - p : null;
}

async function wlxKline(secid) {  const hit = WLX_KL_CACHE.get(secid);
  if (hit && Date.now() - hit.ts < 5 * 60 * 1000) return hit.rows;
  const p = `/api/qt/stock/kline/get?secid=${secid}&klt=101&fqt=1&lmt=260&end=20500101`
    + `&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56,f57`;
  let rows;
  try {
    const j = await fetchPush2His(p, 1);
    rows = ((j.data && j.data.klines) || []).map(s => {
      const a = s.split(',');
      return { d: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4], v: +a[5], amt: +a[6] };
    });
  } catch (e) {
    // 东财限流：腾讯日K兜底（wlxCalcPeriod 只用 开收高低/日期，量额缺失无影响）
    let rows = null;
    try {
      rows = (await txKline(secid, 101, 260)).map(r => {
        const dt = new Date(r.timestamp);
        const d = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
        return { d, o: r.open, c: r.close, h: r.high, l: r.low, v: r.volume || 0, amt: 0 };
      });
    } catch (e2) {
      // 腾讯 WAF（501 挑战）时再退新浪日K（不复权，跨除权日略有误差，仅影响兜底期）
      // 注意：北交所（4/8/92 开头）必须用 bj 前缀，否则新浪返回空数组，周期技术列全 --
      try {
        const [mkt, cd] = secid.split('.');
        const sym = (mkt === '1' ? 'sh' : (/^(4|8|92)/.test(cd) ? 'bj' : 'sz')) + cd;
        const r3 = await fetch(`https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=260`,
          { headers: { ...UA, Referer: 'https://finance.sina.com.cn/' }, signal: AbortSignal.timeout(8000) });
        const arr = await r3.json();
        if (Array.isArray(arr) && arr.length) {
          rows = arr.map(x => ({ d: String(x.day).slice(0, 10), o: +x.open, c: +x.close, h: +x.high, l: +x.low, v: +x.volume || 0, amt: 0 }));
        }
      } catch (e3) { /* 全源失败：rows=[] */ }
    }
    if (!rows) rows = [];
    WLX_KL_CACHE.set(secid, { ts: Date.now(), rows });
    return rows;
  }
  WLX_KL_CACHE.set(secid, { ts: Date.now(), rows });
  return rows;
}

async function wlxIndexCloses() {
  if (WLX_IDX_CACHE.rows.length && Date.now() - WLX_IDX_CACHE.ts < 30 * 60 * 1000) return WLX_IDX_CACHE.rows;
  let rows = [];
  try {
    const p = `/api/qt/stock/kline/get?secid=1.000001&klt=101&fqt=1&lmt=260&end=20500101`
      + `&fields1=f1,f2,f3&fields2=f51,f53`;
    const j = await fetchPush2His(p, 1);
    rows = ((j.data && j.data.klines) || []).map(s => +s.split(',')[1]);
  } catch (e) {
    // push2 被封：新浪指数日K兜底
    try {
      const r = await fetch('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=260',
        { headers: { ...UA, Referer: 'https://finance.sina.com.cn/' }, signal: AbortSignal.timeout(8000) });
      const arr = await r.json();
      if (Array.isArray(arr)) rows = arr.map(x => +x.close);
    } catch (e2) { /* 降级：空数组 */ }
  }
  WLX_IDX_CACHE.rows = rows; WLX_IDX_CACHE.ts = Date.now();
  return rows;
}

function wlxCalcPeriod(kl, price, preClose, totalShares, idxCloses) {
  const out = {};
  if (!kl || kl.length < 2) return out;
  const n = kl.length, last = n - 1;
  const cur = Number.isFinite(price) && price > 0 ? price : kl[last].c;
  const base = i => (i >= 0 && i < n && kl[i].c > 0) ? kl[i].c : null;
  const pctFrom = i => { const b = base(i); return b ? (cur / b - 1) * 100 : null; };
  [1, 3, 5, 10, 20, 30, 60].forEach(k => { out['pct' + k] = pctFrom(last - k); });
  out.pct60 = out.pct60 != null ? out.pct60 : pctFrom(Math.max(0, last - 60));
  out.pctYear = pctFrom(Math.max(0, last - 250));
  // 月初至今 / 年初至今：以本月（本年）第一个交易日的前一日收盘为基准
  const year = kl[last].d.slice(0, 4), month = kl[last].d.slice(0, 7);
  const firstIdxOf = pre => kl.findIndex(x => x.d.startsWith(pre));
  const mi = firstIdxOf(month), yi = firstIdxOf(year);
  out.pctMonth = mi > 0 ? pctFrom(mi - 1) : null;
  out.pctYtd = yi > 0 ? pctFrom(yi - 1) : null;
  // 连涨天 / 年内涨停天 / 年振幅
  let up = 0;
  for (let i = last; i > 0 && kl[i].c > kl[i - 1].c; i--) up++;
  out.upDays = up;
  const win = kl.slice(Math.max(1, n - 250));
  out.limitUpDays = win.filter((x, i) => i > 0 && win[i - 1].c > 0 && (x.c / win[i - 1].c - 1) * 100 >= 9.7).length;
  const hi = Math.max(...win.map(x => x.h)), lo = Math.min(...win.filter(x => x.l > 0).map(x => x.l));
  out.yearAmp = lo > 0 ? (hi - lo) / lo * 100 : null;
  // 均线 / 形态
  const ma = k => { const a = kl.slice(Math.max(0, n - k)); return a.reduce((s, x) => s + x.c, 0) / a.length; };
  const ma5 = ma(5), ma20 = ma(20), ma60 = ma(60);
  out.ma5Dist = ma5 > 0 ? (cur / ma5 - 1) * 100 : null;
  const form = v => v == null ? null : (v > 3 ? '上行' : v < -3 ? '下行' : '整理');
  out.shortForm = form(out.pct5); out.midForm = form(out.pct20); out.longForm = form(out.pct60);
  out.hint = ma5 > ma20 * 1.01 ? '多头排列' : ma5 < ma20 * 0.99 ? '空头排列' : '均线纠缠';
  // 强弱度 = 个股 20 日涨幅 - 同期上证指数涨幅；贝塔 = 近 60 日收益协方差 / 指数方差
  if (idxCloses && idxCloses.length > 25) {
    const ix = idxCloses.length - 1;
    const idxPct20 = ix - 20 >= 0 ? (idxCloses[ix] / idxCloses[ix - 20] - 1) * 100 : null;
    out.strength = (out.pct20 != null && idxPct20 != null) ? out.pct20 - idxPct20 : null;
    const sr = [], ir = [];
    for (let k = 0; k < 60; k++) {
      const si = last - k, ii = ix - k;
      if (si > 0 && ii > 0) { sr.push(kl[si].c / kl[si - 1].c - 1); ir.push(idxCloses[ii] / idxCloses[ii - 1] - 1); }
    }
    if (sr.length > 20) {
      const avg = a => a.reduce((s, x) => s + x, 0) / a.length;
      const ms = avg(sr), mi2 = avg(ir);
      let cov = 0, varI = 0;
      for (let i = 0; i < sr.length; i++) { cov += (sr[i] - ms) * (ir[i] - mi2); varI += (ir[i] - mi2) ** 2; }
      out.beta = varI > 0 ? cov / varI : null;
    }
  }
  // 活跃度：近 5 日平均振幅（%），比单日涨跌幅更能反映交投活跃程度
  const recent = kl.slice(Math.max(1, n - 5));
  out.active = recent.length ? recent.reduce((s, x) => s + (x.l > 0 ? (x.h - x.l) / x.l * 100 : 0), 0) / recent.length : null;
  out.prevAmount = (kl[last - 1] && kl[last - 1].amt > 0) ? kl[last - 1].amt : null;   // 0=兜底K线无金额，交雪球补
  out.openAmount = null;                     // 开盘金额：数据源不提供
  out.capChange = (Number.isFinite(preClose) && Number.isFinite(totalShares)) ? (cur - preClose) * totalShares : null;
  // 当日相对昨收的各个价位涨幅
  if (Number.isFinite(preClose) && preClose > 0) {
    const rel = v => Number.isFinite(v) ? (v / preClose - 1) * 100 : null;
    out.openPct = rel(kl[last].o); out.highPct = rel(kl[last].h); out.lowPct = rel(kl[last].l);
    out.avgPct = (kl[last].v > 0) ? rel(kl[last].amt / (kl[last].v * 100)) : null;
    out.pullbackPct = (kl[last].h - cur) / preClose * 100;   // 回头波
    out.attackPct = (cur - kl[last].l) / preClose * 100;     // 攻击波
  }
  return out;
}

function wlxNum(v) { return v == null || v === '-' || v === '' ? null : (Number.isFinite(+v) ? +v : null); }
function wlxDate(v) { return v ? String(v).slice(0, 10) : null; }
// 依次取第一个非空值（用于多报表回退）
function wlxPick(...vals) { for (const v of vals) { const n = wlxNum(v); if (n != null) return n; } return null; }
// 某些字段（员工人数、研发费用）只在半年报/年报披露，从历史报告行里找最近一期非空值
function wlxFromRows(row, key) {
  const rows = row && row.__rows;
  if (!Array.isArray(rows)) return null;
  for (const r of rows) { const n = wlxNum(r[key]); if (n != null) return n; }
  return null;
}

// 涨速近似：服务端滚动价格窗口（前端每 5s 轮询 watchlist-ex 时采样），
// 涨速% = 现价相对约 5 分钟前价格的涨跌幅（东财 f22 口径近似）。窗口样本不足时返回 null。
const SPEED_HIST = new Map();   // code -> [{t, p}]
function calcSpeed(code, price) {
  if (!Number.isFinite(price) || price <= 0) return null;
  const now = Date.now();
  if (SPEED_HIST.size > 3000) SPEED_HIST.clear();   // 防膨胀（正常自选+榜单页 ≤ 几百只）
  let h = SPEED_HIST.get(code);
  if (!h) { h = []; SPEED_HIST.set(code, h); }
  if (!h.length || now - h[h.length - 1].t > 2500) h.push({ t: now, p: price });
  while (h.length && now - h[0].t > 8 * 60 * 1000) h.shift();
  const target = now - 5 * 60 * 1000;
  let ref = null;
  for (const s of h) { if (s.t <= target) ref = s; else break; }
  if (!ref && h.length > 1 && now - h[0].t >= 60 * 1000) ref = h[0];   // 采样不足 5 分钟时用最早样本近似
  if (!ref) return null;
  return (price / ref.p - 1) * 100;
}

// 涨停价：按板块 10% / 创业科创 20% / 北交所 30% / ST 5%
function limitUpPrice(code, preClose, name) {
  if (!Number.isFinite(preClose) || preClose <= 0) return null;
  const rate = (/^(688|689)/.test(code) || /^30/.test(code)) ? 0.20
    : (/^(4|8|92)/.test(code) ? 0.30
      : (name && String(name).includes('ST') ? 0.05 : 0.10));
  return Math.round(preClose * (1 + rate) * 100) / 100;
}

// 封单派生：现价 >= 涨停价 且 买一仍有挂单 → 封单额 = 买一量(手→股)×涨停价；
// 封成比 = 封单量 / 当日成交量。未涨停（或买一被吃空）时为 null，前端显示 '--'（符合业务语义）。
function calcSeal(code, price, preClose, name, bid1, volume) {
  const limitUp = limitUpPrice(code, preClose, name);
  if (limitUp == null || !Number.isFinite(price) || price < limitUp - 1e-6) return null;
  const vol = wlxNum(bid1);
  if (!vol || vol <= 0) return null;
  return { sealAmount: vol * 100 * price, sealRatio: (Number.isFinite(volume) && volume > 0) ? vol * 100 / volume : null };
}

app.get('/api/watchlist-ex', async (req, res) => {
  const ids = String(req.query.secids || '').split(',').filter(Boolean).slice(0, 50);
  if (!ids.length) return res.json({ code: 0, map: {} });
  try {
    // ① 批量实时字段
    let qmap = {};
    try {
      const j = await fetchPush2(`/api/qt/ulist.np/get?ut=${UT}&secids=${ids.join(',')}&fltt=2&invt=2&fields=${WLX_QUOTE_FIELDS}`);
      for (const d of ((j.data && j.data.diff) || [])) qmap[(d.f13 === 1 ? '1.' : '0.') + d.f12] = d;
    } catch (e) { /* 实时字段降级 */ }

    // ② 腾讯五档批量（委买/委卖总量）
    let tx = {};
    try { tx = await fetchTencent(ids.map(toTxSymbol)); } catch (e) { /* 降级 */ }

    // ②′ 基本行情兜底：东财限流 / 不覆盖（如部分北交所个股）导致某只缺失时，
    //     用已取到的腾讯数据补齐 名称/价格/涨幅/开高低收/量额/换手/量比/市值/估值/股本 等字段
    for (const id of ids) {
      if (qmap[id]) continue;
      const code = id.split('.')[1];
      const d = tx[code];
      if (!d) continue;
      const px = d.price > 0 ? d.price : null;
      qmap[id] = {
        f2: d.price, f3: d.pct, f4: d.chg, f5: d.volume, f6: d.amount, f7: d.amplitude,
        f8: d.turnover, f10: d.volRatio, f12: code, f13: id.startsWith('1.') ? 1 : 0,
        f14: d.name, f15: d.high, f16: d.low, f17: d.open, f18: d.preClose,
        f20: d.totalCap, f21: d.floatCap,
        f9: d.pe, f23: d.pb,                                    // 市盈率 / 市净率
        f38: (d.totalCap > 0 && px) ? d.totalCap / px : null,   // 总股本 ≈ 总市值/现价
        f39: (d.floatCap > 0 && px) ? d.floatCap / px : null    // 流通股本 ≈ 流通市值/现价
      };
    }

    // ③ 财务批量 + ④ K线派生（并发受限）
    const codes = ids.map(s => s.split('.')[1]);
    const [fins, idxCloses] = await Promise.all([
      wlxFinancials(codes).catch(() => ({})),
      wlxIndexCloses().catch(() => [])
    ]);
    const kls = await mapLimit(ids, 8, async secid => {
      try { return await wlxKline(secid); } catch (e) { return []; }
    });
    // ⑥ 腾讯分笔派生（竞价组字段 + 2分钟金额，竞价笔当日缓存）+ 近12月股息率（datacenter 批量）
    //    + 雪球昨成交额（东财K线被封时补）+ emweb 发行类型/H股本（24h 缓存）
    // ⑦ 分笔派生 + 涨停池（今日/昨日封单额）
    const [tickArr, divBy, xqAmtBy, emArr, ztToday, ztPrev] = await Promise.all([
      mapLimit(ids, 5, async secid => { try { return await wlxTicksInfo(secid); } catch (e) { return null; } }),
      wlxDividends(codes).catch(() => ({})),
      wlxXqAmounts(codes).catch(() => ({})),
      mapLimit(ids, 4, async secid => { try { return await wlxEmwebInfo(secid); } catch (e) { return null; } }),
      wlxZTPool(cnDate(0)).catch(() => new Map()),
      wlxPrevSealMap().catch(() => new Map())
    ]);
    // 涨速/五分钟涨跌：优先用分笔回看价格（零额外请求，沪深腾讯/北交所新浪都能覆盖最近 5 分钟），
    // 分笔页跨度不够（成交稀疏股）才回落新浪 1 分钟 K。
    const minkBy = {};
    const needMink = ids.filter((id, i) => {
      const tk0 = tickArr[i];
      if (tk0 && tk0.speed1m != null && tk0.min5v != null) return false;
      return !(wlxNum(qmap[id] && qmap[id].f22) != null && wlxNum(qmap[id] && qmap[id].f11) != null);
    });
    if (needMink.length) {
      const arr = await mapLimit(needMink, 8, async secid => {
        try { return await wlxMinK(secid, wlxNum((qmap[secid] || {}).f2)); } catch (e) { return null; }
      });
      needMink.forEach((id, i) => { if (arr[i]) minkBy[id] = arr[i]; });
    }
    // ⑤ 限流兜底批量：资金流（60s缓存）+ 行业/地域/概念（24h缓存），仅对 ulist 缺失的个股发起
    // 注意：ulist 降级时可能返回字段值 '-'（有效键但无值），必须用 wlxNum 判定，不能用 != null
    const needFF = ids.filter(id => !(qmap[id] && wlxNum(qmap[id].f62) != null));
    const needBoards = ids.filter(id => {
      const c = qmap[id] && qmap[id].f103;
      return !(c && c !== '-');
    });
    const [ffMap, boardsMap] = await Promise.all([
      needFF.length ? mapLimit(needFF, 6, async secid => wlxFundFlow(secid).catch(() => null)) : [],
      needBoards.length ? mapLimit(needBoards, 4, async secid => wlxBoardsInfo(secid).catch(() => null)) : []
    ]);
    const ffBy = {}; needFF.forEach((id, i) => { ffBy[id] = ffMap[i]; });
    const bdBy = {}; needBoards.forEach((id, i) => { bdBy[id] = boardsMap[i]; });
    // fflow 仍失败的（push2 集群被封），用 datacenter 大户资金报表批量二级兜底
    const needDc = needFF.filter(id => !ffBy[id]);
    if (needDc.length) {
      const dc = await wlxFundFlowDc(needDc.map(id => id.split('.')[1])).catch(() => ({}));
      for (const id of needDc) {
        const d = dc[id.split('.')[1]];
        if (d && (d.main != null || d.xl != null || d.dl != null)) ffBy[id] = d;
      }
    }
    // 新浪 MoneyFlow 三级兜底：DC 报表无中单/小单列、北交所无 DC 数据，缺哪项补哪项
    const needSina = needFF.filter(id => {
      const d = ffBy[id];
      return !d || d.zl == null || d.small == null;
    });
    if (needSina.length) {
      await mapLimit(needSina, 5, async id => {
        const sf = await wlxFundFlowSina(id).catch(() => null);
        if (!sf) return;
        const cur = ffBy[id] || {};
        ffBy[id] = {
          main: cur.main != null ? cur.main : sf.main,
          xl: cur.xl != null ? cur.xl : sf.xl,
          dl: cur.dl != null ? cur.dl : sf.dl,
          zl: cur.zl != null ? cur.zl : sf.zl,
          small: cur.small != null ? cur.small : sf.small
        };
      });
    }

    const map = {};
    ids.forEach((secid, i) => {
      const code = secid.split('.')[1];
      const s = qmap[secid] || {}, t = tx[code] || {}, f = fins[code] || {};
      const main = f.main || {}, bal = f.bal || {}, inc = f.inc || {}, cash = f.cash || {}, hold = f.holder || {}, dBal = f.dmskBal || {};
      const price = wlxNum(s.f2), preClose = wlxNum(s.f18);
      const totalShares = wlxNum(s.f38), floatShares = wlxNum(s.f39);
      const totalCap = wlxNum(s.f20), floatCap = wlxNum(s.f21);
      const per = wlxCalcPeriod(kls[i], price, preClose, totalShares, idxCloses);
      // 限流兜底数据
      const ff = ffBy[secid] || null;                 // 资金流（元）
      const bd = bdBy[secid] || null;                 // 行业/地域/概念（新浪资料页）
      const org = f.org || {};                        // 公司概况（上市日期/证监会行业）
      const amountV = wlxNum(s.f6) || (t && t.amount);
      const ffPct = v => (ff && v != null && amountV > 0) ? v / amountV * 100 : null;
      const ttmProfit = wlxTTMProfit(main.__rows);
      const annualProfit = (() => {
        const rows = main.__rows;
        if (!Array.isArray(rows)) return null;
        const r = rows.find(x => String(x.REPORT_DATE || '').slice(0, 10).endsWith('12-31') && wlxNum(x.PARENTNETPROFIT) != null);
        return r ? wlxNum(r.PARENTNETPROFIT) : null;
      })();

      const sumLevel = arr => arr && arr.length ? arr.reduce((a, x) => a + (wlxNum(x[1]) || 0), 0) : null;
      const bidVol = sumLevel(t.bids), askVol = sumLevel(t.asks);
      // 盘中专有派生：封单（腾讯五档买一×涨停判定）/ 涨速（服务端滚动价格窗口）
      const seal = calcSeal(code, price, preClose, s.f14, t.bids && t.bids[0] && t.bids[0][1], wlxNum(s.f5) || wlxNum(t.volume));
      const speedCalc = calcSpeed(code, price);
      // 竞价组派生（腾讯分笔 p=0 首笔 = 9:25 集合竞价）
      const tk = tickArr[i] || null;
      const a = tk && tk.auction;
      let openGrab = null, openVolRatio = null, openTurnZ = null, auctionLimitBuy = null;
      // 竞价溢价（先算，供无方向分笔源定号）
      const premium = (a && Number.isFinite(a.price) && preClose > 0) ? (a.price / preClose - 1) * 100 : null;
      if (a) {
        // 竞价净主动买额：B 买 / S 卖；新浪等无方向源（flag=4）按竞价溢价方向近似定号
        openGrab = a.flag === 2 ? a.amt
          : (a.flag === 1 ? -a.amt
            : (premium != null && premium < 0 ? -a.amt : a.amt));
        const lu = limitUpPrice(code, preClose, s.f14);
        if (lu != null && Number.isFinite(a.price) && Math.abs(a.price - lu) < 1e-6) auctionLimitBuy = a.amt;   // 竞价涨停买入额
        const prevKl = kls[i] && kls[i].length > 1 ? kls[i][kls[i].length - 2] : null;
        openVolRatio = (prevKl && prevKl.v > 0) ? a.vol / (prevKl.v / 240) : null;   // 竞价量比 = 竞价量/昨日每分钟均量
        openTurnZ = (floatShares > 0) ? a.vol * 100 / floatShares * 100 : null;      // 竞价换手
      }
      const amt2min = tk ? tk.amt2min : null;
      const shortTurn = (amt2min != null && price > 0 && floatShares > 0) ? (amt2min / price) / floatShares * 100 : null;   // 短换手 = 2分钟量/流通股本
      const divYield = (wlxNum(divBy[code]) != null && price > 0) ? divBy[code] / price * 100 : null;
      // 开盘金额（竞价笔）
      const openAmountV = a ? a.amt : null;
      // 昨日开盘涨幅：昨开/昨昨收（盘前时 kl[last]=最近交易日=今日锚点，kl[last-1]=昨日，自动切换）
      const klArr = kls[i] || [];
      const prevOpenPct = (klArr.length > 2 && klArr[klArr.length - 2].o > 0 && klArr[klArr.length - 3].c > 0)
        ? (klArr[klArr.length - 2].o / klArr[klArr.length - 3].c - 1) * 100 : null;
      // 开盘昨比% = 今日开盘涨幅(开盘价/昨收) - 昨日开盘涨幅
      const openPctToday = (Number.isFinite(s.f17) && preClose > 0) ? (s.f17 / preClose - 1) * 100 : null;
      const openVsPrev = (openPctToday != null && prevOpenPct != null) ? openPctToday - prevOpenPct : null;
      // 竞价昨比% = 今日竞价涨幅(竞价价/昨收) - 昨日竞价涨幅(昨日竞价价≈昨开，集合竞价产生开盘价)
      const aPct = (a && preClose > 0) ? (a.price / preClose - 1) * 100 : null;
      const auctionVsPrev = (aPct != null && prevOpenPct != null) ? aPct - prevOpenPct : null;
      const prevAmountV = wlxPick(per.prevAmount, xqAmtBy[code]);
      // 封单额：优先腾讯五档实时（买一量×涨停价），缺失时用东财涨停池的收盘封单额；
      // 开盘昨封比% = 今日开盘(竞价)金额 / 昨日封单额 × 100 —— 昨日封单额取自按日期可查的涨停池（push2ex）。
      const ztT = ztToday.get(code) || null;
      const ztP = ztPrev.get(code) || null;
      const sealPool = (ztT && wlxNum(ztT.seal) > 0) ? wlxNum(ztT.seal) : null;
      const sealAmountV = seal ? seal.sealAmount : sealPool;
      const sealRatioV = seal ? seal.sealRatio : ((sealPool && amountV > 0) ? sealPool / amountV : null);
      const openSealVsPrev = (openAmountV != null && ztP && wlxNum(ztP.seal) > 0) ? openAmountV / wlxNum(ztP.seal) * 100 : null;
      const em = emArr[i] || null;
      const revenue = wlxNum(inc.TOTAL_OPERATE_INCOME), opCash = wlxNum(cash.NETCASH_OPERATE);
      const o = {
        // 实时行情（前端每 5s 轮询此接口，这些字段每次取新）
        code, name: s.f14 || null,
        price, pct: wlxNum(s.f3), chg: wlxNum(s.f4), open: wlxNum(s.f17), high: wlxNum(s.f15),
        low: wlxNum(s.f16), preClose, volume: wlxNum(s.f5), amount: wlxNum(s.f6),
        amplitude: wlxNum(s.f7), turnover: wlxNum(s.f8), volRatio: wlxNum(s.f10),
        now: wlxPick(s.f59, tk && tk.lastVol),
        speed: wlxPick(s.f22, tk && tk.speed1m, (minkBy[secid] && minkBy[secid].speed), speedCalc),
        min5: wlxPick(s.f11, tk && tk.min5v, (minkBy[secid] && minkBy[secid].min5)),
        // 委托 / 竞价 / 资金流
        bid1: wlxNum(t.bids && t.bids[0] && t.bids[0][0]), ask1: wlxNum(t.asks && t.asks[0] && t.asks[0][0]),
        bidVol, askVol, unmatchVol: (bidVol != null && askVol != null) ? bidVol - askVol : null,
        innerVol: wlxNum(s.f35) != null ? wlxNum(s.f35) : wlxNum(t.inner),
        outerVol: wlxNum(s.f34) != null ? wlxNum(s.f34) : wlxNum(t.outer),
        weibi: wlxNum(s.f33) != null ? wlxNum(s.f33)
          : ((bidVol != null && askVol != null && bidVol + askVol > 0) ? (bidVol - askVol) / (bidVol + askVol) * 100 : null),
        // 资金流：ulist f62 系限流缺失时，用 fflow 端点兜底（占比 = 净额/成交额）
        mainNet: wlxPick(s.f62, ff && ff.main), mainNetPct: wlxPick(s.f184, ffPct(ff && ff.main)),
        xlNet: wlxPick(s.f66, ff && ff.xl), xlPct: wlxPick(s.f69, ffPct(ff && ff.xl)),
        dlNet: wlxPick(s.f72, ff && ff.dl), dlPct: wlxPick(s.f75, ffPct(ff && ff.dl)),
        zlNet: wlxPick(s.f78, ff && ff.zl), zlPct: wlxPick(s.f81, ffPct(ff && ff.zl)),
        smallNet: wlxPick(s.f84, ff && ff.small), smallPct: wlxPick(s.f87, ffPct(ff && ff.small)),
        // 市值 / 股本 / 估值（PE静态/PE TTM 限流缺失时按报表净利推算）
        totalCap, floatCap, totalShares, floatShares, aFreeShares: wlxNum(main.A_FREE_SHARE),
        peDynamic: wlxNum(s.f9), pb: wlxNum(s.f23),
        peStatic: wlxPick(s.f114, (annualProfit > 0 && totalCap > 0) ? totalCap / annualProfit : null),
        peTTM: wlxPick(s.f115, (ttmProfit != null && ttmProfit !== 0 && totalCap > 0) ? totalCap / ttmProfit : null),   // 亏损股允许负值
        ps: (totalCap > 0 && revenue > 0) ? totalCap / (revenue * 4 / 3) : null,   // 市销率（营收年化估算）
        pcf: (totalCap > 0 && opCash > 0) ? totalCap / (opCash * 4 / 3) : null,    // 市现率（经营现金流年化估算）
        bps: wlxNum(main.BPS) != null ? wlxNum(main.BPS) : wlxNum(s.f113),
        listDate: s.f26 ? String(s.f26).slice(0, 10) : wlxDate(org.LISTING_DATE),
        industry: s.f100 || (org.BOARD_NAME_LEVEL ? String(org.BOARD_NAME_LEVEL).split('-')[0] : null) || (bd && bd.industry) || null,
        region: s.f102 || (bd && bd.region) || null, concepts: s.f103 || (bd && bd.concepts) || null,
        // 周期 / 技术形态
        ...per,
        pct60: per.pct60 != null ? per.pct60 : wlxNum(s.f24),
        pctYtd: per.pctYtd != null ? per.pctYtd : wlxNum(s.f25),
        floatSharesZ: floatShares, turnoverZ: wlxNum(s.f8), floatCapZ: floatCap,
        // 财务：报表期
        reportName: main.REPORT_DATE_NAME || null,
        financeUpdate: wlxDate(main.NOTICE_DATE || bal.NOTICE_DATE || inc.REPORT_DATE),
        // 财务：资产负债（单位元，前端按「亿」显示）
        totalAssets: wlxPick(bal.TOTAL_ASSETS, dBal.TOTAL_ASSETS), netAssets: wlxPick(bal.TOTAL_PARENT_EQUITY, dBal.TOTAL_EQUITY),
        minorityEquity: wlxNum(bal.MINORITY_EQUITY), debtRatio: wlxPick(main.ZCFZL, dBal.DEBT_ASSET_RATIO),
        currentAssets: wlxNum(bal.TOTAL_CURRENT_ASSETS), fixedAsset: wlxPick(bal.FIXED_ASSET, dBal.FIXED_ASSET),
        intangibleAsset: wlxNum(bal.INTANGIBLE_ASSET), currentLiab: wlxNum(bal.TOTAL_CURRENT_LIAB),
        monetaryFunds: wlxPick(bal.MONETARYFUNDS, dBal.MONETARYFUNDS), inventory: wlxPick(bal.INVENTORY, dBal.INVENTORY),
        accountsRece: wlxPick(bal.ACCOUNTS_RECE, dBal.ACCOUNTS_RECE), contractLiab: wlxNum(bal.CONTRACT_LIAB),
        capitalReserve: wlxNum(bal.CAPITAL_RESERVE), undistributedProfit: wlxNum(bal.UNASSIGN_RPOFIT),
        // 财务：利润表
        revenue: wlxNum(inc.TOTAL_OPERATE_INCOME), opCost: wlxNum(inc.OPERATE_COST),
        opProfit: wlxNum(inc.OPERATE_PROFIT), investIncome: wlxNum(inc.INVEST_INCOME),
        totalProfit: wlxNum(inc.TOTAL_PROFIT), taxProfit: wlxNum(inc.NETPROFIT),
        netProfit: wlxNum(inc.PARENT_NETPROFIT), deductNetProfit: wlxNum(inc.DEDUCT_PARENT_NETPROFIT),
        incomeTax: wlxNum(inc.INCOME_TAX),
        // 财务：现金流
        operatingCash: wlxNum(cash.NETCASH_OPERATE), investCash: wlxNum(cash.NETCASH_INVEST),
        financeCash: wlxNum(cash.NETCASH_FINANCE), totalCash: wlxNum(cash.CCE_ADD), endCash: wlxNum(cash.END_CCE),
        // 财务：每股 / 利润率 / 研发 / 员工
        eps: wlxNum(main.EPSJB), mgzbgj: wlxNum(main.MGZBGJ), mgwfplr: wlxNum(main.MGWFPLR),
        mgjyxjje: wlxNum(main.MGJYXJJE), roe: wlxNum(main.ROEJQ), netMargin: wlxNum(main.XSJLL),
        grossMargin: wlxNum(main.XSMLL), opMargin: (wlxNum(inc.OPERATE_PROFIT) != null && wlxNum(inc.TOTAL_OPERATE_INCOME) > 0) ? wlxNum(inc.OPERATE_PROFIT) / wlxNum(inc.TOTAL_OPERATE_INCOME) * 100 : null,
        rdExpense: wlxPick(inc.RESEARCH_EXPENSE, main.RDEXPEND, wlxFromRows(main, 'RDEXPEND'), wlxFromRows(inc, 'RESEARCH_EXPENSE')),
        staffNum: wlxPick(main.STAFF_NUM, wlxFromRows(main, 'STAFF_NUM')),
        profitYoy: wlxNum(main.PARENTNETPROFITTZ), revenueYoy: wlxNum(main.TOTALOPERATEREVETZ),
        equityRatio: (() => { const eq = wlxPick(bal.TOTAL_PARENT_EQUITY, dBal.TOTAL_EQUITY), ta = wlxPick(bal.TOTAL_ASSETS, dBal.TOTAL_ASSETS); return (eq != null && ta > 0) ? eq / ta * 100 : null; })(),
        // 股东
        holderNum: wlxNum(hold.HOLDER_NUM), avgHoldNum: wlxNum(hold.AVG_HOLD_NUM),
        avgMarketCap: wlxNum(hold.AVG_MARKET_CAP), holderChange: wlxNum(hold.HOLDER_NUM_RATIO),
        // 自选（本地记录，前端合并）
        selfDate: null, selfPrice: null, selfReturn: null,
        // 数据源不提供的通达信专有字段，保持 null → 前端显示 '--'（openSealVsPrev 需昨日封单历史，暂无源）
        premium, shortTurn, amt2min, openGrab, openVsPrev, openAmount: openAmountV, prevAmount: prevAmountV,
        volSpeed: tk ? tk.volSpeed : null,
        openSealVsPrev, openVolRatio, openTurnZ, auctionLimitBuy,
        auctionVsPrev, sealRatio: sealRatioV, sealAmount: sealAmountV, abCap: null,
        bAShares: null, hShares: em && em.hShares, dividendYield: divYield, issueType: em && em.issueType, tradeCode: null,
        note: s.f103 ? String(s.f103).split(',')[0] : null
      };
      map[secid] = o;
    });
    res.json({ code: 0, map, ts: Date.now() });
  } catch (e) {
    res.json({ code: 1, msg: e.message, map: {} });
  }
});

// 指数实时（顶部行情条）：优先东财，失败回退腾讯（sh000001 等指数代码）
// 腾讯分笔成交（备用源）：取最后两页
async function fetchTencentTicks(secid) {
  const c = toTxSymbol(secid);
  const load = async url => {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error('tx ' + res.status);
    return new TextDecoder('gbk').decode(await res.arrayBuffer());
  };
  // 页面时间范围
  const meta = await load(`https://stock.gtimg.cn/data/index.php?appn=detail&action=page&c=${c}`);
  const pages = (meta.match(/\[[^\]]*\]/) || [''])[0].replace(/["\[\]]/g, '').split('|').filter(Boolean);
  if (!pages.length) throw new Error('tx no pages');
  const targets = [Math.min(pages.length, 60), Math.min(pages.length - 1, 60)].filter(p => p >= 1);
  const out = [];
  for (const p of [...new Set(targets)]) {
    const raw = await load(`https://stock.gtimg.cn/data/index.php?appn=detail&action=data&c=${c}&p=${p}`);
    const m = raw.match(/\[(.*)\]/s);
    if (!m) continue;
    for (const seg of m[1].split('|')) {
      const f = seg.split('/');
      if (f.length < 7) continue;
      out.push({ time: f[1], price: +f[2], volume: +f[4], flag: f[6] === 'B' ? 2 : f[6] === 'S' ? 1 : 4 });
    }
  }
  return out;
}

// 腾讯分笔派生（竞价组字段 + 2分钟金额）：
//   p=0 首笔即 9:25 集合竞价笔（量/额/买卖方向，当日固定 → 缓存）；
//   最后页为实时最新笔 → 求和最近 2 分钟成交额（30s 缓存，盘中轮询够用）。
// 分笔格式：idx/time/price/chg/vol(手)/amt(元)/flag(B|S)
// 重要：缓存标记用「分笔所属交易日」（meta 首段日期），而非自然日——
//       盘前/周末腾讯返回上一交易日分笔，若按自然日标记会把旧竞价笔污染到次日开盘后。
const WLX_TICK_CACHE = new Map();   // code -> { ts, date(所属交易日), auction, amt2min, lastVol, volSpeed }
async function wlxTicksInfo(secid) {
  const code = secid.split('.')[1];
  const c = toTxSymbol(secid);
  const load = async url => {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error('tx ' + res.status);
    return new TextDecoder('gbk').decode(await res.arrayBuffer());
  };
  // meta 总是拉：① 分笔所属交易日 ② 总页数（很轻量）
  let tradeDate = null;
  try {
    const meta = await load(`https://stock.gtimg.cn/data/index.php?appn=detail&action=page&c=${c}`);
    const md = /(\d{8})/.exec(meta);
    if (md) tradeDate = md[1].replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  } catch (e) { /* meta 失败：tradeDate=null */ }
  const hit = tradeDate ? WLX_TICK_CACHE.get(code) : null;
  // TTL 加抖动（0~12s）：避免几十只股票在同一秒集体过期，导致每次轮询出现一次请求洪峰
  const tickJitter = (code.charCodeAt(code.length - 1) * 7919 + code.length * 131) % 12000;
  if (hit && hit.date === tradeDate && Date.now() - hit.ts < 30 * 1000 + tickJitter) {
    return { auction: hit.auction, amt2min: hit.amt2min, lastVol: hit.lastVol, volSpeed: hit.volSpeed, speed1m: hit.speed1m, min5v: hit.min5v, tradeDate };
  }
  let auction = hit && hit.date === tradeDate ? hit.auction : null;
  let amt2min = null, lastVol = null, volSpeed = null, speed1m = null, min5v = null;
  try {
    const parsePage = raw => {
      const m = raw.match(/\[(.*)\]/s);
      if (!m) return [];
      return m[1].split('|').map(seg => {
        const f = seg.split('/');   // idx/time/price/chg/vol/amt/flag
        return f.length >= 7 ? { time: f[1], price: +f[2], vol: +f[4], amt: +f[5], flag: f[6] === 'B' ? 2 : f[6] === 'S' ? 1 : 4 } : null;
      }).filter(Boolean);
    };
    // 竞价笔：p=0 首笔（缓存命中则跳过）
    if (!auction) {
      try {
        const raw = await load(`https://stock.gtimg.cn/data/index.php?appn=detail&action=data&c=${c}&p=0`);
        const segs = parsePage(raw);
        const a = segs.find(x => x.time.startsWith('09:25')) || segs[0];
        if (a && a.vol > 0) auction = a;
      } catch (e) { /* 竞价笔缺失不影响 amt2min */ }
    }
    // 最后页（最新笔）
    const pages = await load(`https://stock.gtimg.cn/data/index.php?appn=detail&action=page&c=${c}`)
      .then(t => (t.match(/\[[^\]]*\]/) || [''])[0].replace(/["\[\]]/g, '').split('|').filter(Boolean))
      .catch(() => []);
    const lastP = pages.length - 1;
    if (lastP >= 0) {
      const raw = await load(`https://stock.gtimg.cn/data/index.php?appn=detail&action=data&c=${c}&p=${lastP}`);
      const segs = parsePage(raw);
      if (segs.length) {
        const last = segs[segs.length - 1];
        const t0 = last.time;
        const min = s => ((+s.slice(0, 2)) * 60 + (+s.slice(3, 5)));
        const cutoff = min(t0) - 2;
        amt2min = segs.filter(x => min(x.time) >= cutoff).reduce((s2, x) => s2 + (x.amt || 0), 0) || null;
        lastVol = last.vol > 0 ? last.vol : null;   // 现量 = 最新一笔成交量（手）
        // 涨速 / 五分钟涨跌：用本页分笔回看 1 / 5 分钟前的成交价（东财 f22/f11 被限流时的主要来源）
        const priceAgo = m => {
          const cut = min(last.time) - m;
          let p = null;
          for (const x of segs) { if (min(x.time) <= cut) p = x.price; else break; }
          return p;
        };
        const p1 = priceAgo(1), p5 = priceAgo(5);
        if (p1 > 0) speed1m = (last.price / p1 - 1) * 100;
        if (p5 > 0) min5v = (last.price / p5 - 1) * 100;
        // 量涨速：最新一分钟成交量 vs 之前分钟均量（%）
        const buckets = {};
        for (const x of segs) { const m2 = x.time.slice(0, 5); buckets[m2] = (buckets[m2] || 0) + x.vol; }
        const mins = Object.keys(buckets);
        if (mins.length >= 2) {
          const v0 = buckets[mins[mins.length - 1]];
          const rest = mins.slice(0, -1);
          const avg = rest.reduce((s2, m2) => s2 + buckets[m2], 0) / rest.length;
          if (avg > 0) volSpeed = (v0 / avg - 1) * 100;
        }
      }
    }
  } catch (e) { /* 全失败：返回缓存/空 */ }
  // ⑤ 腾讯分笔缺失（北交所整段无数据 / 停牌股 / 单页失败）→ 新浪分笔兜底
  //    腾讯 detail 对 bj 代码返回 0 字节，此前北交所竞价组字段一律 '--'，本条即为绕过方案。
  if (!auction || amt2min == null) {
    const s = await wlxTicksSina(secid).catch(() => null);
    if (s) {
      auction = auction || s.auction;
      amt2min = amt2min != null ? amt2min : s.amt2min;
      lastVol = lastVol != null ? lastVol : s.lastVol;
      volSpeed = volSpeed != null ? volSpeed : s.volSpeed;
      speed1m = speed1m != null ? speed1m : s.speed1m;
      min5v = min5v != null ? min5v : s.min5v;
      if (!tradeDate) tradeDate = s.tradeDate;
    }
  }
  WLX_TICK_CACHE.set(code, { ts: Date.now(), date: tradeDate, auction, amt2min, lastVol, volSpeed, speed1m, min5v });
  return { auction, amt2min, lastVol, volSpeed, speed1m, min5v, tradeDate };
}

// ===== 新浪分笔（北交所 / 腾讯分笔缺失的兜底源）=====
// https://vip.stock.finance.sina.com.cn/quotes_service/view/CN_TransListV2.php?symbol=bj920002&num=3000
// 返回：var trade_item_list[i] = new Array('15:00:05','23074','48.500','DOWN');  —— 时间/量(股)/价/方向
// 数组「最新在前」；最后一笔（09:25:02）即集合竞价笔；方向是涨跌方向而非主动买卖（竞价笔恒 EQUAL）。
const SINA_TICK_CACHE = new Map();   // code -> { day, auction, amt2min, lastVol, volSpeed, ts }
async function sinaTickRows(symbol, num) {
  const res = await fetch(`https://vip.stock.finance.sina.com.cn/quotes_service/view/CN_TransListV2.php?symbol=${symbol}&num=${num}`, {
    headers: { 'User-Agent': UA['User-Agent'], Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error('sina ticks ' + res.status);
  const txt = new TextDecoder('gbk').decode(await res.arrayBuffer());
  const rows = [];
  const re = /'(\d{2}:\d{2}:\d{2})',\s*'(\d+)',\s*'([\d.]+)',\s*'(\w+)'/g;
  let m;
  while ((m = re.exec(txt))) rows.push({ time: m[1], vol: +m[2], price: +m[3], dir: m[4] });
  rows.reverse();   // 改为时间升序
  return rows;
}
// 由分笔序列派生：竞价笔 / 2分钟金额 / 现量 / 量涨速（新浪量单位为股，统一转手）
function tickStats(rows, volIsShares) {
  if (!rows.length) return null;
  const toHands = v => (volIsShares ? Math.max(1, Math.round(v / 100)) : v);
  const amtOf = x => (x.amt != null ? x.amt : x.price * x.vol * (volIsShares ? 1 : 100));
  const a0 = rows.find(x => x.time.startsWith('09:25')) || rows[0];
  const auction = a0 && a0.vol > 0
    ? { time: a0.time, price: a0.price, vol: toHands(a0.vol), amt: amtOf(a0), flag: 4 }
    : null;
  const last = rows[rows.length - 1];
  const min = s => (+s.slice(0, 2)) * 60 + (+s.slice(3, 5));
  const cutoff = min(last.time) - 2;
  const recent = rows.filter(x => min(x.time) >= cutoff);
  const amt2min = recent.reduce((s, x) => s + amtOf(x), 0) || null;
  const lastVol = last.vol > 0 ? toHands(last.vol) : null;
  // 涨速 / 五分钟涨跌（分笔回看价格，与东财 f22 / f11 同口径）
  const priceAgo = m => {
    const cut = min(last.time) - m;
    let p = null;
    for (const x of rows) { if (min(x.time) <= cut) p = x.price; else break; }
    return p;
  };
  const p1 = priceAgo(1), p5 = priceAgo(5);
  const speed1m = p1 > 0 ? (last.price / p1 - 1) * 100 : null;
  const min5v = p5 > 0 ? (last.price / p5 - 1) * 100 : null;
  const buckets = {};
  for (const x of rows) { const k = x.time.slice(0, 5); buckets[k] = (buckets[k] || 0) + (volIsShares ? x.vol / 100 : x.vol); }
  const mins = Object.keys(buckets);
  let volSpeed = null;
  if (mins.length >= 2) {
    const v0 = buckets[mins[mins.length - 1]];
    const rest = mins.slice(0, -1);
    const avg = rest.reduce((s, k) => s + buckets[k], 0) / rest.length;
    if (avg > 0) volSpeed = (v0 / avg - 1) * 100;
  }
  return { auction, amt2min, lastVol, volSpeed, speed1m, min5v, lastTime: last.time };
}
async function wlxTicksSina(secid) {
  const code = secid.split('.')[1];
  const symbol = toTxSymbol(secid);
  const now = Date.now();
  let c = SINA_TICK_CACHE.get(code);
  // 竞价笔当日固定：每个「交易日」只拉一次全量分笔（约 80KB）；其余时间只拉最近 60 笔算 2 分钟金额
  const hhmm = new Date().getHours() * 100 + new Date().getMinutes();
  const dayKey = new Date().toISOString().slice(0, 10);
  const sameDay = c && c.day === dayKey;
  if (!sameDay) {
    try {
      const full = await sinaTickRows(symbol, 3000);
      const st = tickStats(full, true);
      if (st && st.auction) {
        // 盘前（<09:15）拿到的是上一交易日整段：竞价笔仍有效（它就是该交易日的竞价），直接缓存
        c = { day: dayKey, auction: st.auction, amt2min: st.amt2min, lastVol: st.lastVol, volSpeed: st.volSpeed, speed1m: st.speed1m, min5v: st.min5v, lastTime: st.lastTime, ts: now };
        SINA_TICK_CACHE.set(code, c);
      } else if (st) {
        c = { day: dayKey, auction: null, amt2min: st.amt2min, lastVol: st.lastVol, volSpeed: st.volSpeed, speed1m: st.speed1m, min5v: st.min5v, lastTime: st.lastTime, ts: now };
        SINA_TICK_CACHE.set(code, c);
      }
    } catch (e) { /* 全量失败：退回轻量请求 */ }
  } else if (now - (c.ts || 0) < 45 * 1000) {
    return { auction: c.auction, amt2min: c.amt2min, lastVol: c.lastVol, volSpeed: c.volSpeed, speed1m: c.speed1m, min5v: c.min5v, tradeDate: null };
  }
  // 轻量刷新：最近 60 笔（含全部最新成交）
  try {
    const rows = await sinaTickRows(symbol, 60);
    const st = tickStats(rows, true);
    if (st) {
      const base = c || { day: dayKey };
      const fresh = { ...base, amt2min: st.amt2min, lastVol: st.lastVol, volSpeed: st.volSpeed, speed1m: st.speed1m, min5v: st.min5v, lastTime: st.lastTime, ts: now };
      SINA_TICK_CACHE.set(code, fresh);
      return { auction: fresh.auction || null, amt2min: fresh.amt2min, lastVol: fresh.lastVol, volSpeed: fresh.volSpeed, speed1m: fresh.speed1m, min5v: fresh.min5v, tradeDate: null };
    }
  } catch (e) { /* 忽略 */ }
  return c ? { auction: c.auction, amt2min: c.amt2min, lastVol: c.lastVol, volSpeed: c.volSpeed, speed1m: c.speed1m, min5v: c.min5v, tradeDate: null } : null;
}

// ===== 涨速 / 五分钟涨跌（东财 f22 / f11 被限流时的计算兜底）=====
// 新浪 1 分钟 K 线（北交所同样支持）：涨速% = 现价/1分钟前收盘-1；五分钟涨跌% = 现价/5分钟前收盘-1
const MINK_CACHE = new Map();   // code -> { ts, speed, min5 }
async function wlxMinK(secid, price) {
  const code = secid.split('.')[1];
  const cached = MINK_CACHE.get(code);
  if (cached && Date.now() - cached.ts < 120 * 1000) {
    const px = Number.isFinite(price) && price > 0 ? price : cached.close;
    return { speed: cached.speed, min5: cached.min5 };
  }
  const symbol = toTxSymbol(secid);
  const url = `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${symbol}&scale=1&ma=no&datalen=12`;
  const res = await fetch(url, { headers: { 'User-Agent': UA['User-Agent'], Referer: 'https://finance.sina.com.cn/' }, signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error('sina mink ' + res.status);
  const arr = await res.json();
  if (!Array.isArray(arr) || arr.length < 2) throw new Error('sina mink empty');
  const bars = arr.map(x => ({ t: String(x.day).slice(11, 16), c: +x.close })).filter(x => Number.isFinite(x.c));
  if (bars.length < 2) throw new Error('sina mink invalid');
  const lastPx = (Number.isFinite(price) && price > 0) ? price : bars[bars.length - 1].c;
  const prev1 = bars[bars.length - 2].c;
  const min = s => (+s.slice(0, 2)) * 60 + (+s.slice(3, 5));
  const tLast = min(bars[bars.length - 1].t);
  let ref5 = null;
  for (const b of bars) { if (min(b.t) <= tLast - 5) ref5 = b.c; else break; }
  const speed = prev1 > 0 ? (lastPx / prev1 - 1) * 100 : null;
  const min5 = ref5 > 0 ? (lastPx / ref5 - 1) * 100 : null;
  MINK_CACHE.set(code, { ts: Date.now(), speed, min5, close: bars[bars.length - 1].c });
  return { speed, min5 };
}

// ===== 东财涨停池（唯一可用的 push2ex 通道）：昨日封单额 / 今日封单额 =====
// 解决 openSealVsPrev（开盘昨封比）无历史封单的缺口；同时可校准封单额（五档缺失时）。
// 返回 { code: { seal(封单额元), amount(成交额), price(收盘价/涨停价), lbc(连板), fbt(首封HHMMSS), zbc(炸板次数) } }
const ZT_POOL_CACHE = new Map();   // 'YYYYMMDD' -> { ts, map }
const PUSH2EX_UT = '7eea3edcaed734bea9cbfc24409ed989';   // push2ex 专用 ut（用行情 ut 会返回 rc=205）
function cnDate(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000 + 8 * 3600000);   // 转中国时区
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}
async function wlxZTPool(dateStr) {
  const cached = ZT_POOL_CACHE.get(dateStr);
  const isToday = dateStr === cnDate(0);
  const ttl = isToday ? 5 * 60 * 1000 : 12 * 3600 * 1000;
  if (cached && Date.now() - cached.ts < ttl) return cached.map;
  const map = new Map();
  try {
    for (let pi = 0; pi < 8; pi++) {
      const url = `https://push2ex.eastmoney.com/getTopicZTPool?ut=${PUSH2EX_UT}&dpt=wz.ztzt&Pageindex=${pi}&pagesize=200&sort=fbt%3Aasc&date=${dateStr}`;
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('ztpool ' + res.status);
      const j = await res.json();
      const pool = (j.data && j.data.pool) || [];
      for (const r of pool) {
        map.set(String(r.c), {
          seal: wlxNum(r.fund), amount: wlxNum(r.amount), price: wlxNum(r.p) != null ? wlxNum(r.p) / 100 : null,
          lbc: wlxNum(r.lbc), fbt: r.fbt, zbc: wlxNum(r.zbc), name: r.n
        });
      }
      const tc = j.data && j.data.tc;
      if (!pool.length || pool.length < 200 || (tc && map.size >= tc)) break;
    }
  } catch (e) { /* 通道失败：返回空表，字段降级为 null */ }
  // 只有拿到数据才缓存（空表可能是临时限流，不能钉死 12 小时）
  if (map.size) ZT_POOL_CACHE.set(dateStr, { ts: Date.now(), map });
  return map;
}
// 昨日封单额（上一交易日涨停池）：日期向前找最多 6 天（跳过周末/节假日空池）
let PREV_SEAL = { ts: 0, map: new Map() };
async function wlxPrevSealMap() {
  if (Date.now() - PREV_SEAL.ts < 30 * 60 * 1000 && PREV_SEAL.map.size) return PREV_SEAL.map;
  for (let i = 1; i <= 6; i++) {
    const d = cnDate(-i);
    const m = await wlxZTPool(d).catch(() => new Map());
    if (m.size) { PREV_SEAL = { ts: Date.now(), map: m }; return m; }
  }
  return PREV_SEAL.map;
}

// 昨日竞价价说明：腾讯 day/query 历史分笔 date 参数不生效（恒返回最新日）、新浪 transHis 已停用、
// pytdx 公网服务器匿名行情已收紧（数据通道全空）——历史竞价笔无免费源。
// 但「昨日竞价价 = 昨日开盘价」（集合竞价产生开盘价，准确定义），故竞价昨比用日K派生。


// 分笔成交明细：优先东财，失败回退腾讯
app.get('/api/details', async (req, res) => {
  const { secid = '1.600519', pos = '-500' } = req.query;
  const path = `/api/qt/stock/details/get?ut=${UT}&secid=${secid}&fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55&pos=${pos}`;
  try {
    const j = await fetchPush2(path);
    const list = (j.data && j.data.details ? j.data.details : []).map(s => {
      const p = s.split(',');
      return { time: p[0], price: +p[1], volume: +p[2], count: +p[3], flag: +(p[4] || 0) }; // flag: 2买 1卖 4中性
    });
    if (list.length) return res.json({ code: 0, list });
    throw new Error('data empty');
  } catch (e) {
    try {
      const list = await fetchTencentTicks(secid);
      res.json({ code: 0, source: 'tencent', list });
    } catch (e2) { res.json({ code: 1, msg: e.message + ' / ' + e2.message, list: [] }); }
  }
});

// 搜索股票
require('./modules/market')(app, { fetchOnce, fetchPush2, fetchTencent, fetchSinaGbk, isTradingSession, toTxSymbol, regionCache, UT });
const marketLight = createMarketLight({
  getEntries: () => {
    const entry = LIST_SKELETON.get(QB_FS_ALL);
    if (!entry) return [];
    return [...entry.rows.values()].map(row => ({
      code: String(row.f12 || ''),
      secid: (String(row.f13) === '1' ? '1.' : '0.') + String(row.f12 || ''),
      symbol: toTxSymbol((String(row.f13) === '1' ? '1.' : '0.') + String(row.f12 || '')),
    }));
  },
  fetchBatch: async batch => {
    const quotes = await fetchTencent(batch.map(item => item.symbol), true);
    return { rows: batch.map(item => ({ code: item.code, ...(quotes[item.code] || {}) })) };
  },
});

require('./modules/market-overview').mountMarketOverview(app, () => {
  try {
    const snap = readQuoteSnapshot();
    return { name: 'snapshot', rows: Object.values(snap.rows), ts: snap.ts, dataTs: snap.dataTs || null,
      listed: snap.listed ?? snap.total, complete: snap.complete === true };
  } catch {
    return null;
  }
}, () => {
  const entry = LIST_SKELETON.get(QB_FS_ALL);
  if (!entry) return null;
  // 部分历史骨架用采集时刻填 f124，不能把该值直接当作交易所报价时间。
  return { name: 'skeleton', rows: entry.rows.values(), dataTs: null, ts: entry.ts,
    listed: entry.total || null };
}, () => marketLight.get(), {
  snapshotFile: path.join(CACHE_DIR, '.market-overview-close.json'),
});

const server = http.createServer(app);
server.on('close', () => {
  closeHistory?.().catch(error => console.error('[history mysql]', error.code || error.name));
});
let backgroundTimers = [];

function refreshEquityUniverse(reason) {
  void equityUniverse.refresh().then(result => {
    if (result.error) {
      console.log(`[equity-universe] ${reason}刷新未完成: ${result.error}`);
      return;
    }
    console.log(`[equity-universe] ${reason}刷新完成: ${result.snapshot.total} 只，${result.membershipCoverage}`);
  }).catch(error => console.log('[equity-universe] 刷新异常: ' + error.message));
}

function startServer({ port = Number(PORT), host, background = true } = {}) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  loadRegionCacheFile();
  loadKlineCache();
  loadMinIndex();
  loadHistIndex();
  return equityUniverse.load().then(() => new Promise((resolve, reject) => {
    const onError = error => reject(error);
    server.once('error', onError);
    server.listen({ port, host }, () => {
      server.removeListener('error', onError);
      if (background) {
        if (process.env.PANPANLE_DISABLE_COMMUNITY_ANALYTICS !== '1') {
          const { createCommunityAnalyticsScheduler } = require('./modules/community-analytics-scheduler');
          const { runCommunityAnalytics } = require('./modules/community-analytics-job');
          const dataDir = path.resolve(process.env.PANPANLE_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
          const logFile = path.join(dataDir, 'logs', 'community-analytics.log');
          const scheduler = createCommunityAnalyticsScheduler({
            lockPath: path.join(dataDir, '.community-analytics.lock'),
            rebuild: () => runCommunityAnalytics({ dataDir }),
            log: entry => { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, JSON.stringify(entry) + '\n'); },
          });
          void scheduler.tick();
          backgroundTimers.push(scheduler.start());
        }
        buildSinaBoardMap().catch(() => {});
        buildEmBoardTypes().catch(() => {});
        backgroundTimers = [
          setInterval(cleanSessions, 3600 * 1000),
          setInterval(refreshQuoteSnapshots, 30 * 1000),
          setTimeout(warmQuoteSnapshot, 45000),
          setTimeout(() => skeletonBackfill().catch(() => {}), 5000),
          setTimeout(() => skeletonRefreshSweep('startup').catch(() => {}), 8000),
          setInterval(() => buildSinaBoardMap().catch(() => {}), 10 * 60 * 1000),
          setInterval(() => buildEmBoardTypes().catch(() => {}), 60 * 60 * 1000),
        ];
        const configuredRefreshMs = Number(process.env.PANPANLE_UNIVERSE_REFRESH_MS);
        const refreshMs = Number.isSafeInteger(configuredRefreshMs) && configuredRefreshMs >= 1000
          ? configuredRefreshMs : 24 * 60 * 60 * 1000;
        const universeTimer = setInterval(() => refreshEquityUniverse('周期'), refreshMs);
        universeTimer.unref?.();
        backgroundTimers.push(universeTimer);
        refreshEquityUniverse('启动');
        prefetchIdxDay().catch(e => console.log('[idx-day] 预取异常: ' + e.message));
      }
      resolve(server.address());
    });
  }));
}

function stopServer() {
  for (const timer of backgroundTimers) clearTimeout(timer);
  backgroundTimers = [];
  bsKill();
  if (server.listening) server.close();
}

if (require.main === module) {
  startServer()
    .then(address => console.log('盘盘乐已启动: http://localhost:' + address.port))
    .catch(error => { console.error('服务启动失败:', error.message); process.exitCode = 1; });
}
module.exports = { app, server, startServer, stopServer };
