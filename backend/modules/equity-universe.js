const fs = require('node:fs/promises');
const path = require('node:path');

const COMPLETE_COVERAGE = new Set(['authoritative', 'provider-complete']);
const VALID_COVERAGE = new Set([...COMPLETE_COVERAGE, 'stale', 'partial']);
const VALID_MARKETS = new Set(['SH', 'SZ', 'BJ']);
const VALID_STATUSES = new Set(['active', 'inactive']);
const MARKET_ORDER = ['SH', 'SZ', 'BJ'];
const MARKET_CODE_PATTERNS = {
  SH: /^(60|68)\d{4}$/,
  SZ: /^(00|30)\d{4}$/,
  BJ: /^(?:[48]\d{5}|92\d{4})$/,
};
const PAGE_CONCURRENCY = 4;
const PAGE_RETRIES = 2;

function asIsoTime(now) {
  const value = typeof now === 'function' ? now() : Date.now();
  const timestamp = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(timestamp)) throw new TypeError('now must return a date or timestamp');
  return new Date(timestamp).toISOString();
}

function securityKey(security) {
  return security.market + ':' + security.code;
}

function normalizeListedEquity({ market, code, name, source }) {
  const normalizedMarket = String(market || '').toUpperCase();
  const normalizedCode = String(code || '');
  const normalizedName = String(name || '').trim();
  if (!MARKET_CODE_PATTERNS[normalizedMarket]?.test(normalizedCode)) throw new Error('证券代码与市场不匹配');
  if (!normalizedName || normalizedName.length > 80) throw new Error('证券名称无效');
  if (!source) throw new Error('证券来源无效');
  return {
    market: normalizedMarket,
    code: normalizedCode,
    name: normalizedName,
    status: 'active',
    source: String(source),
  };
}

function normalizeSecurity(provider, raw) {
  const value = provider.normalize(raw);
  if (!value || typeof value !== 'object') throw new Error('证券记录无法标准化');

  const market = String(value.market || provider.market).toUpperCase();
  const code = String(value.code || '');
  const name = String(value.name || '').trim();
  const status = value.status || 'active';
  const source = String(value.source || provider.name || '').trim();

  if (!VALID_MARKETS.has(market) || market !== provider.market) throw new Error('证券市场无效');
  if (!/^\d{6}$/.test(code)) throw new Error('证券代码必须为六位数字');
  if (!name || name.length > 80) throw new Error('证券名称无效');
  if (!VALID_STATUSES.has(status)) throw new Error('证券状态无效');
  if (!source) throw new Error('证券来源无效');

  return { market, code, name, status, source };
}

function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.schemaVersion !== 1 || !COMPLETE_COVERAGE.has(snapshot.membershipCoverage)) return null;
  if (typeof snapshot.capturedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.capturedAt))) return null;
  if (!Array.isArray(snapshot.securities) || !Array.isArray(snapshot.sourceCounts)) return null;
  if (snapshot.total !== snapshot.securities.length) return null;

  const seen = new Set();
  for (const security of snapshot.securities) {
    if (!security || !VALID_MARKETS.has(security.market) || !/^\d{6}$/.test(String(security.code)) ||
        !String(security.name || '').trim() || !VALID_STATUSES.has(security.status) || !String(security.source || '').trim()) {
      return null;
    }
    const key = securityKey(security);
    if (seen.has(key)) return null;
    seen.add(key);
  }
  return snapshot;
}

function compareSecurities(left, right) {
  const marketDifference = MARKET_ORDER.indexOf(left.market) - MARKET_ORDER.indexOf(right.market);
  return marketDifference || left.code.localeCompare(right.code);
}

function compareProviders(left, right) {
  const marketDifference = MARKET_ORDER.indexOf(left.market) - MARKET_ORDER.indexOf(right.market);
  return marketDifference || left.name.localeCompare(right.name);
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  const errors = [];
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        errors.push(error);
      }
    }
  });
  await Promise.all(workers);
  if (errors.length) throw errors[0];
  return results;
}

function createEquityUniverse({ providers, cacheFile, now = Date.now, wait } = {}) {
  const configuredProviders = Array.isArray(providers) ? providers.slice() : [];
  const cachePath = cacheFile ? path.resolve(cacheFile) : null;
  const pause = wait || (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  let snapshot = null;
  let previousSnapshot = null;
  let loaded = false;
  let refreshPromise = null;
  let cacheError = null;
  let lastAttempt = null;

  async function load() {
    if (loaded) return snapshot;
    loaded = true;
    if (!cachePath) return null;
    try {
      const parsed = JSON.parse(await fs.readFile(cachePath, 'utf8'));
      snapshot = validateSnapshot(parsed);
      if (!snapshot) cacheError = '证券名单缓存格式无效';
    } catch (error) {
      if (error.code !== 'ENOENT') cacheError = '证券名单缓存无法读取';
    }
    return snapshot;
  }

  async function fetchProvider(provider) {
    const result = {
      name: provider.name,
      market: provider.market,
      reported: null,
      received: 0,
      unique: 0,
      error: null,
    };
    const securities = new Map();
    try {
      if (!provider.name || !VALID_MARKETS.has(provider.market) || !Number.isSafeInteger(provider.pageSize) ||
          provider.pageSize < 1 || typeof provider.count !== 'function' || typeof provider.fetchPage !== 'function' ||
          typeof provider.normalize !== 'function') {
        throw new Error('证券数据源配置无效');
      }

      const reported = Number(await provider.count());
      result.reported = reported;
      if (!Number.isSafeInteger(reported) || reported < 1) throw new Error('数据源报告数量无效');

      const pageCount = Math.ceil(reported / provider.pageSize);
      const pages = Array.from({ length: pageCount }, (_, index) => index + 1);
      const pageRows = await mapLimit(pages, PAGE_CONCURRENCY, async pageNumber => {
        const expected = Math.min(provider.pageSize, reported - (pageNumber - 1) * provider.pageSize);
        let lastError;
        for (let attempt = 0; attempt <= PAGE_RETRIES; attempt++) {
          try {
            const response = await provider.fetchPage(pageNumber, provider.pageSize);
            const rows = Array.isArray(response) ? response : response?.rows;
            if (!Array.isArray(rows)) throw new Error('分页响应不是数组');
            if (response && !Array.isArray(response) && response.reported != null && Number(response.reported) !== reported) {
              throw new Error('分页期间数据源报告数量发生变化');
            }
            if (rows.length !== expected) throw new Error(`第 ${pageNumber} 页数量异常`);
            return rows;
          } catch (error) {
            lastError = error;
            if (attempt < PAGE_RETRIES) await pause(250 * (attempt + 1));
          }
        }
        throw lastError;
      });

      const rows = pageRows.flat();
      result.received = rows.length;
      for (const raw of rows) {
        const security = normalizeSecurity(provider, raw);
        const key = securityKey(security);
        if (securities.has(key)) throw new Error('同一数据源重复证券 ' + key);
        securities.set(key, security);
      }
      result.unique = securities.size;
      if (result.received !== reported || result.unique !== reported) throw new Error('有效证券数量与数据源报告不一致');

      const reportedAfter = Number(await provider.count());
      if (!Number.isSafeInteger(reportedAfter) || reportedAfter !== reported) throw new Error('分页期间数据源报告数量发生变化');
      return { result, securities: [...securities.values()] };
    } catch (error) {
      result.unique = securities.size;
      result.error = error && error.message ? error.message : '证券数据源抓取失败';
      return { result, securities: null };
    }
  }

  async function writeSnapshot(nextSnapshot) {
    if (!cachePath) return;
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    const temporary = `${cachePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await fs.writeFile(temporary, JSON.stringify(nextSnapshot), { encoding: 'utf8', flag: 'wx' });
      await fs.rename(temporary, cachePath);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function doRefresh() {
    await load();
    const attemptedAt = asIsoTime(now);
    const providerResults = await Promise.all(configuredProviders.map(fetchProvider));
    const providerStatus = providerResults.map(item => item.result);
    const failures = providerStatus.filter(item => item.error);
    let error = failures.map(item => `${item.name}: ${item.error}`).join('; ');

    if (!configuredProviders.length) error = '没有配置证券数据源';
    if (!error) {
      const merged = new Map();
      for (const providerResult of providerResults) {
        for (const security of providerResult.securities) {
          const key = securityKey(security);
          if (!merged.has(key)) merged.set(key, security);
        }
      }
      if (!merged.size) error = '证券数据源没有返回有效记录';
      else {
        const authorities = configuredProviders.filter(provider => provider.authorityVerified === true);
        const coveredMarkets = new Set(providerStatus.filter(item => !item.error).map(item => item.market));
        const authoritative = authorities.length === configuredProviders.length &&
          MARKET_ORDER.every(market => coveredMarkets.has(market));
        const nextSnapshot = {
          schemaVersion: 1,
          capturedAt: attemptedAt,
          membershipCoverage: authoritative ? 'authoritative' : 'provider-complete',
          authority: {
            verified: authoritative,
            source: authoritative ? authorities.map(provider => provider.name) : null,
            checkedAt: authoritative ? attemptedAt : null,
          },
          sourceCounts: providerStatus.slice().sort(compareProviders),
          total: merged.size,
          securities: [...merged.values()].sort(compareSecurities),
        };
        try {
          await writeSnapshot(nextSnapshot);
          previousSnapshot = snapshot;
          snapshot = nextSnapshot;
          cacheError = null;
          error = null;
        } catch (writeError) {
          error = '证券名单缓存写入失败: ' + writeError.message;
        }
      }
    }

    const coverage = error ? (snapshot ? 'stale' : 'partial') : snapshot.membershipCoverage;
    lastAttempt = {
      at: attemptedAt,
      membershipCoverage: coverage,
      providers: providerStatus,
      error,
    };
    return { membershipCoverage: coverage, snapshot, error };
  }

  function refresh() {
    if (refreshPromise) return refreshPromise;
    refreshPromise = doRefresh().finally(() => { refreshPromise = null; });
    return refreshPromise;
  }

  function list({ market, offset = 0, limit = 100, version } = {}) {
    let selected = snapshot;
    if (version && selected?.capturedAt !== version) {
      selected = previousSnapshot?.capturedAt === version ? previousSnapshot : null;
    }
    const start = Number.isSafeInteger(Number(offset)) && Number(offset) >= 0 ? Number(offset) : 0;
    const size = Number.isSafeInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 100;
    const securities = selected
      ? selected.securities.filter(security => !market || security.market === market)
      : [];
    return {
      list: securities.slice(start, start + size).map(security => ({ ...security })),
      total: securities.length,
      snapshot: selected,
      versionMismatch: Boolean(version && !selected),
    };
  }

  function status() {
    const coverage = lastAttempt?.error
      ? (snapshot ? 'stale' : 'partial')
      : snapshot?.membershipCoverage || 'partial';
    return {
      membershipCoverage: coverage,
      stale: coverage === 'stale',
      capturedAt: snapshot?.capturedAt || null,
      total: snapshot?.total || 0,
      sourceCounts: snapshot?.sourceCounts || [],
      lastAttempt: lastAttempt || {
        at: null,
        membershipCoverage: coverage,
        providers: [],
        error: cacheError,
      },
    };
  }

  return { load, refresh, list, status };
}

module.exports = { createEquityUniverse, normalizeListedEquity };
