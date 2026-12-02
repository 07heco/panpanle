// Keep browser regressions independent of live data providers.
const originalFetch = global.fetch;
const listing = JSON.parse(process.env.PANPANLE_TEST_QUOTE_LISTING || 'null')?.rows;
let localOrigin;
global.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.origin === localOrigin) return originalFetch(input, options);
  if (listing && url.hostname.endsWith('.eastmoney.com') && url.pathname === '/api/qt/clist/get') {
    const size = Math.min(100, Number(url.searchParams.get('pz')));
    const start = (Number(url.searchParams.get('pn')) - 1) * size;
    return Response.json({ data: { total: listing.length, diff: listing.slice(start, start + size) } });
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
