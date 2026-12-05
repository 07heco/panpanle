// Keep browser regressions independent of live data providers.
const originalFetch = global.fetch;
const listing = JSON.parse(process.env.PANPANLE_TEST_QUOTE_LISTING || 'null')?.rows;
const quoteEnrichment = JSON.parse(process.env.PANPANLE_TEST_QUOTE_ENRICHMENT || 'null');
const sinaRegion = JSON.parse(process.env.PANPANLE_TEST_SINA_REGION || 'null');
const sinaBoards = JSON.parse(process.env.PANPANLE_TEST_SINA_BOARDS || 'null');
const trends = JSON.parse(process.env.PANPANLE_TEST_TRENDS || 'null');
if (trends?.now) {
  const now = Date.parse(trends.now);
  Date.now = () => now;
}
let localOrigin;
global.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.origin === localOrigin) {
    if (quoteEnrichment && url.pathname === '/api/watchlist-ex') {
      const secids = (url.searchParams.get('secids') || '').split(',').filter(Boolean);
      const map = Object.fromEntries(secids.filter(secid => quoteEnrichment[secid])
        .map(secid => [secid, quoteEnrichment[secid]]));
      return Response.json({ code: 0, map });
    }
    return originalFetch(input, options);
  }
  if (listing && url.hostname.endsWith('.eastmoney.com') && url.pathname === '/api/qt/clist/get') {
    const size = Math.min(100, Number(url.searchParams.get('pz')));
    const start = (Number(url.searchParams.get('pn')) - 1) * size;
    return Response.json({ data: { total: listing.length, diff: listing.slice(start, start + size) } });
  }
  if (sinaRegion && url.hostname === 'money.finance.sina.com.cn' &&
      url.pathname === '/q/view/newFLJK.php' && url.searchParams.get('param') === 'area') {
    return new Response(JSON.stringify(sinaRegion));
  }
  if (trends && url.hostname === 'push2his.eastmoney.com' && url.pathname === '/api/qt/stock/trends2/get') {
    return Response.json({ data: { preClose: 10, trends: trends.eastmoney[url.searchParams.get('secid')] || [] } });
  }
  if (trends && url.hostname === 'ifzq.gtimg.cn' && url.pathname === '/appstock/app/minute/query') {
    return Response.json({ data: trends.tencent });
  }
  const board = sinaBoards?.[url.searchParams.get('node')];
  if (board && url.hostname === 'vip.stock.finance.sina.com.cn') {
    if (url.pathname.endsWith('.getHQNodeStockCount')) return Response.json(String(board.total ?? board.rows.length));
    if (url.pathname.endsWith('.getHQNodeData')) {
      if (board.sort && url.searchParams.get('sort') !== board.sort) return new Response('unexpected sort', { status: 400 });
      const page = Number(url.searchParams.get('page'));
      if (page === board.failPage) return new Response('unavailable', { status: 503 });
      const size = Number(url.searchParams.get('num'));
      return Response.json(board.rows.slice((page - 1) * size, page * size));
    }
  }
  throw new Error('Live data is disabled in regression tests');
};

const { startServer } = require(process.argv[2]);
startServer({ port: 0, host: '127.0.0.1', background: false }).then(address => {
  localOrigin = 'http://127.0.0.1:' + address.port;
  console.log('TEST_SERVER=' + address.port);
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
