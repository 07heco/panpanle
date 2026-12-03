const mysql = require('mysql2/promise');

const SORT_FIELDS = new Set(['code', 'name', 'ind', 'c', 'chg', 'tr', 'amt', 'mv', 'qc']);

function tradeDate(value, label) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError(label + '须为 YYYY-MM-DD');
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new RangeError(label + '无效');
  }
  return value;
}

function minimum(value, label, floor = -Infinity) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
      !Number.isFinite(Number(value)) || Number(value) < floor) {
    throw new RangeError(label + '无效');
  }
  return value;
}

module.exports = function mountMysqlHistory(app, uri) {
  let pool;
  async function rows(sql, params = []) {
    pool ??= mysql.createPool({ uri, dateStrings: true, decimalNumbers: true, connectionLimit: 4 });
    const [result] = await pool.execute(sql, params);
    return result;
  }

  function route(path, query) {
    app.get('/api/hist/' + path, async (req, res) => {
      try {
        res.json(await query(req.query));
      } catch (error) {
        if (error instanceof RangeError) return res.json({ error: error.message });
        console.error('[history mysql]', error.code || error.name);
        return res.json({ error: 'MySQL 历史行情查询失败，请检查连接和日线数据。' });
      }
    });
  }

  route('meta', async () => {
    const [days, [count]] = await Promise.all([
      rows('SELECT DISTINCT trade_date FROM daily_bars ORDER BY trade_date'),
      rows('SELECT COUNT(*) AS n_stocks FROM securities'),
    ]);
    const dates = days.map(row => row.trade_date);
    return { dates, first: dates[0] ?? null, last: dates.at(-1) ?? null,
      n_dates: dates.length, n_stocks: count.n_stocks, source: 'mysql' };
  });

  route('inds', async () => {
    const industries = await rows('SELECT DISTINCT industry_name FROM securities WHERE industry_name <> ? ORDER BY industry_name', ['']);
    return { inds: industries.map(row => row.industry_name) };
  });

  route('names', async () => {
    const securities = await rows('SELECT code, name FROM securities ORDER BY market, code');
    return Object.fromEntries(securities.map(row => [row.code, row.name]));
  });

  route('search', async ({ q }) => {
    if (typeof q !== 'string' || !q.trim()) return { hits: [] };
    const term = q.trim();
    const hits = await rows(
      'SELECT code, name FROM securities WHERE LOCATE(?, CONVERT(code USING utf8mb4)) > 0 OR LOCATE(?, name) > 0 ' +
      'ORDER BY (CONVERT(code USING utf8mb4) = ?) DESC, (name = ?) DESC, code LIMIT 20', [term, term, term, term]);
    return { hits };
  });

  route('day', async ({ date, sort, dir, top, min_chg, min_amt, ind }) => {
    const requestedDate = tradeDate(date, '交易日');
    const tradeDay = requestedDate ?? (await rows('SELECT MAX(trade_date) AS d FROM daily_bars'))[0].d;
    const sortBy = SORT_FIELDS.has(sort) ? sort : 'amt';
    const direction = dir === 'asc' ? 'asc' : 'desc';
    const limit = typeof top === 'string' && /^\d+$/.test(top)
      ? Math.max(1, Math.min(1000, Number(top))) : 50;
    const minChange = minimum(min_chg, '最低涨跌幅');
    const minAmount = minimum(min_amt, '最低成交额', 0);
    const industry = typeof ind === 'string' && ind.trim() ? ind.trim() : null;
    const result = await rows(
      'WITH ranked AS (' +
      '  SELECT security_id, close_price, change_pct, turnover_pct, amount, total_market_cap,' +
      "    MAX(CASE WHEN adjustment = 'qfq' THEN close_price END) OVER (PARTITION BY security_id) AS qc," +
      "    ROW_NUMBER() OVER (PARTITION BY security_id ORDER BY FIELD(adjustment, 'raw', 'qfq', 'unknown')) AS priority" +
      '  FROM daily_bars WHERE trade_date = ?' +
      '), daily AS (' +
      '  SELECT s.code, s.name, s.industry_name AS ind, b.close_price AS c, b.change_pct AS chg,' +
      '    b.turnover_pct AS tr, b.amount / 100000000 AS amt, b.total_market_cap / 100000000 AS mv, b.qc' +
      '  FROM ranked b JOIN securities s ON s.id = b.security_id WHERE b.priority = 1' +
      ') SELECT daily.*, COUNT(*) OVER () AS row_total FROM daily' +
      ' WHERE (? IS NULL OR chg >= ?) AND (? IS NULL OR amt >= ?) AND (? IS NULL OR ind = ?)' +
      ' ORDER BY ' + sortBy + ' IS NULL, ' + sortBy + ' ' + direction + ', code LIMIT ?',
      [tradeDay, minChange, minChange, minAmount, minAmount, industry, industry, limit]);
    return { date: tradeDay, sort: sortBy, dir: direction, total: result[0]?.row_total ?? 0,
      rows: result.map(({ row_total, ...row }) => row) };
  });

  route('stock', async ({ code, from, to }) => {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new RangeError('个股代码须为六位数字');
    const start = tradeDate(from, '起始日');
    const end = tradeDate(to, '结束日');
    if (start && end && start > end) throw new RangeError('起始日须早于或等于结束日');
    const [security] = await rows('SELECT id, name FROM securities WHERE code = ? ORDER BY market LIMIT 1', [code]);
    if (!security) return { code, name: '', n: 0, rows: [] };
    const range = 'security_id = ? AND trade_date BETWEEN ? AND ?';
    const params = [security.id, start || '1000-01-01', end || '9999-12-31'];
    // Use one adjustment series throughout the interval to avoid jumps at source boundaries.
    const bars = await rows(
      'SELECT trade_date AS d, close_price AS c, volume AS v, adjustment,' +
      " CASE WHEN adjustment = 'qfq' THEN close_price END AS qc" +
      ' FROM daily_bars WHERE ' + range + ' AND adjustment = (' +
      ' SELECT adjustment FROM daily_bars WHERE ' + range +
      " GROUP BY adjustment ORDER BY COUNT(*) DESC, FIELD(adjustment, 'qfq', 'raw', 'unknown') LIMIT 1" +
      ') ORDER BY trade_date', [...params, ...params]);
    return { code, name: security.name, n: bars.length, adjustment: bars[0]?.adjustment ?? null,
      rows: bars.map(({ adjustment, ...bar }) => bar) };
  });

  return async function close() {
    const existing = pool;
    pool = undefined;
    return existing?.end();
  };
};
