// API 封装：全部走本地代理，避免跨域
async function jget(url, options) {
  const r = await fetch(url, options);
  return r.json();
}
const API = {
  // K 线历史条数：日K 10000（≈上市以来全部）、周/月K 5000（数据源自会截到上市首日）、分钟线 320
  kline: (secid, klt, lmt) => jget(`/api/kline?secid=${secid}&klt=${klt}&lmt=${lmt || (klt === '101' ? 10000 : (klt === '102' || klt === '103' || klt === '104') ? 5000 : (['1', '5', '10', '15', '30', '60'].includes(klt) ? 3000 : 320))}`),
  trends: secid => jget(`/api/trends?secid=${secid}`),
  // 历史某日的分时（5 分钟粒度，可回溯到 2020-01）
  minline: (secid, date) => jget(`/api/minline?secid=${secid}&date=${date}`),
  quote: (secid, options) => jget(`/api/quote?secid=${secid}`, options),
  orderbook: (secid, options) => jget(`/api/orderbook?secid=${secid}`, options),
  details: (secid, options) => jget(`/api/details?secid=${secid}&pos=-500`, options),
  list: (fs, fid, pn = 1, pz = 50, po = 1, universeVersion) => {
    const query = new URLSearchParams({ fs, fid, pn: String(pn), pz: String(pz), po: String(po) });
    if (universeVersion) query.set('uv', universeVersion);
    return jget('/api/list?' + query.toString());
  },
  ulist: (secids, fields) => jget(`/api/ulist?secids=${secids}${fields ? '&fields=' + encodeURIComponent(fields) : ''}`),
  quotes: secids => jget(`/api/quotes?secids=${secids}`),
  watchlistEx: secids => jget(`/api/watchlist-ex?secids=${encodeURIComponent(secids)}`),
  qbSnapshot: () => jget('/api/qb-snapshot'),   // 全A股整页快照（盘中/盘后定时预热）
  search: input => jget(`/api/search?input=${encodeURIComponent(input)}`),
  indices: () => jget('/api/indices'),
  stockBoards: secid => jget(`/api/stock-boards?secid=${secid}`),
  sectors: (type = 'industry') => jget(`/api/sectors?type=${type}`),
  sectorStocks: node => jget(`/api/sector-stocks?node=${encodeURIComponent(node)}`),
  recentGet: token => fetch('/api/recent/get', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }).then(r => r.json()),
  recentAdd: (token, secid, name) => fetch('/api/recent/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, secid, name }) }).then(r => r.json()),
  recentDel: (token, secid) => fetch('/api/recent/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, secid }) }).then(r => r.json())
};

// 数字格式化工具
function fmtNum(v, digits = 2) {
  if (v == null || isNaN(v)) return '--';
  return (+v).toFixed(digits);
}
function fmtPct(v) {
  if (v == null || isNaN(v)) return '--';
  const n = +v;
  return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
}
function fmtAmount(v) { // 元 → 万/亿
  if (v == null || isNaN(v)) return '--';
  v = +v;
  if (Math.abs(v) >= 1e12) return (v / 1e12).toFixed(2) + '万亿';
  if (Math.abs(v) >= 1e8) return (v / 1e8).toFixed(2) + '亿';
  if (Math.abs(v) >= 1e4) return (v / 1e4).toFixed(2) + '万';
  return v.toFixed(0);
}
function fmtVol(v) { // 手
  if (v == null || isNaN(v)) return '--';
  v = +v;
  if (Math.abs(v) >= 1e8) return (v / 1e8).toFixed(2) + '亿手';
  if (Math.abs(v) >= 1e4) return (v / 1e4).toFixed(2) + '万手';
  return v.toFixed(0) + '手';
}
// 按涨跌返回 class
function cls(v) {
  if (v == null || isNaN(v) || +v === 0) return 'flat';
  return +v > 0 ? 'up' : 'down';
}
// 与基准（如昨收）比较返回红涨绿跌 class
function cmpClass(v, base) {
  if (v == null || isNaN(v) || base == null || isNaN(base)) return 'flat';
  if (v > base) return 'up';
  if (v < base) return 'down';
  return 'flat';
}
function onTerminalReady(callback) {
  const event = document.getElementById('terminal-shell') ? 'panpanle:terminal-ready' : 'DOMContentLoaded';
  document.addEventListener(event, callback, { once: true });
}

