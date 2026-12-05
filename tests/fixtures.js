const { test: base, expect } = require('@playwright/test');
const { createHash, randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const project = path.resolve(__dirname, '..');
async function authenticatePage(page, request, appUrl) {
  const user = 'browser_' + randomBytes(5).toString('hex');
  const hash = createHash('sha256').update('browser-fixture-password').digest('hex');
  const result = await (await request.post(appUrl + '/api/user/register', {
    data: { user, hash },
  })).json();
  if (result.code !== 0 || !result.token) throw new Error('Unable to create test account: ' + (result.msg || 'unknown error'));
  await page.addInitScript(token => {
    localStorage.setItem('tdx_session_exp', String(Date.now() + 24 * 3600000));
    localStorage.setItem('tdx_token', token);
  }, result.token);
  return result.token;
}

const test = base.extend({
  quoteSnapshot: [null, { scope: 'worker', option: true }],
  quoteListing: [null, { scope: 'worker', option: true }],
  equityUniverse: [null, { scope: 'worker', option: true }],
  quoteEnrichment: [null, { scope: 'worker', option: true }],
  sectorCache: [null, { scope: 'worker', option: true }],
  sinaRegionFixture: [null, { scope: 'worker', option: true }],
  sinaBoards: [null, { scope: 'worker', option: true }],
  trendsFixture: [null, { scope: 'worker', option: true }],
  appInstance: [async ({ quoteSnapshot, quoteListing, equityUniverse, quoteEnrichment, sectorCache, sinaRegionFixture, sinaBoards, trendsFixture }, use) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panpanle-test-'));
    let child;
    let closed;
    try {
      if (quoteSnapshot) {
        const cache = path.join(root, 'cache');
        await fs.mkdir(cache);
        await fs.writeFile(path.join(cache, '.qb-snapshot.json'), JSON.stringify(quoteSnapshot));
      }
      if (equityUniverse) {
        const cache = path.join(root, 'cache');
        await fs.mkdir(cache, { recursive: true });
        await fs.writeFile(path.join(cache, '.equity-universe.json'), JSON.stringify(equityUniverse));
      }
      if (sectorCache) {
        const cache = path.join(root, 'cache');
        await fs.mkdir(cache, { recursive: true });
        await fs.writeFile(path.join(cache, '.sectors-cache.json'), JSON.stringify(sectorCache));
      }
      const server = path.join(project, 'server.js');
      child = spawn(process.execPath, [path.join(__dirname, 'start-test-app.js'), server], {
        cwd: root,
        env: {
          ...process.env,
          PANPANLE_PROJECT_DIR: root,
          PANPANLE_DATA_DIR: path.join(root, 'data'),
          PANPANLE_CACHE_DIR: path.join(root, 'cache'),
          PANPANLE_MARKET_DATA_DIR: path.join(root, 'market-data'),
          PANPANLE_RELEASES_DIR: path.join(root, 'releases'),
          PANPANLE_OFFLINE_DIR: path.join(__dirname, 'fixtures', 'offline'),
          PANPANLE_MYSQL_HISTORY_URL: '',
          PANPANLE_ADMIN_USER: '恢复管理员',
          PANPANLE_TEST_QUOTE_LISTING: JSON.stringify(quoteListing),
          PANPANLE_TEST_QUOTE_ENRICHMENT: JSON.stringify(quoteEnrichment),
          PANPANLE_TEST_SINA_REGION: JSON.stringify(sinaRegionFixture),
          PANPANLE_TEST_SINA_BOARDS: JSON.stringify(sinaBoards),
          PANPANLE_TEST_TRENDS: JSON.stringify(trendsFixture),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      closed = new Promise(resolve => child.once('close', resolve));
      let diagnostics = '';
      child.stderr.on('data', chunk => { diagnostics += chunk; });
      const lines = readline.createInterface({ input: child.stdout });
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Express startup timed out ' + diagnostics)), 10000);
        lines.on('line', line => {
          const match = /^TEST_SERVER=(\d+)$/.exec(line);
          if (match) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
        child.once('error', error => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('exit', code => {
          clearTimeout(timer);
          reject(new Error('Express exited during startup ' + code + ' ' + diagnostics));
        });
      });
      await use({ url: 'http://127.0.0.1:' + port, dataDir: path.join(root, 'data') });
      lines.close();
    } finally {
      if (child) {
        child.kill();
        await closed;
      }
      await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }, { scope: 'worker' }],
  appUrl: [async ({ appInstance }, use) => use(appInstance.url), { scope: 'worker' }],
});

const end = Date.parse('2026-11-27T00:00:00Z');
const candleCount = 10;
const candles = Array.from({ length: candleCount }, (_, index) => ({
  timestamp: end - (candleCount - 1 - index) * 86400000,
  open: 20 + index / 10,
  close: 20.25 + index / 10,
  high: 20.5 + index / 10,
  low: 19.75 + index / 10,
  volume: 1000,
}));

async function useFixedMarket(page) {
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/api/user/') || pathname.startsWith('/api/trade/') || pathname.startsWith('/api/watchlist/')) {
      return route.fallback();
    }
    const responses = {
      '/api/kline': { code: 0, list: candles, source: 'fixture' },
      '/api/minline': {
        code: 0,
        preClose: 20,
        list: [
          { time: '09:30', mins: 570, price: 20, avg: 20, volume: 100 },
          { time: '09:35', mins: 575, price: 20.25, avg: 20.17, volume: 200 },
        ],
      },
    };
    await route.fulfill({ json: responses[pathname] || { code: 0, data: {}, list: [], map: {}, total: 0 } });
  });
}

module.exports = { test, expect, useFixedMarket, authenticatePage, candles };
