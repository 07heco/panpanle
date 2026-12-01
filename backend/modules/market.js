module.exports = function mountMarket(app, { fetchOnce, fetchPush2, fetchTencent, toTxSymbol, regionCache, UT }) {
  app.get('/api/quotes', async (req, res) => {
    const { secids = '' } = req.query;
    if (!secids) return res.json({ code: 0, map: {} });
    const ids = secids.split(',').filter(Boolean).slice(0, 40); // 限制规模，避免过多请求
    try {
      const results = await Promise.all(ids.map(async secid => {
        let inner = null, outer = null, bid1 = null, ask1 = null;
        // 东财：内盘(f49)，单位手
        try {
          const j = await fetchPush2(`/api/qt/stock/get?ut=${UT}&secid=${secid}&invt=2&fltt=2&fields=f49`);
          const d = (j && j.data) || {};
          if (d.f49 != null) inner = d.f49;
        } catch (e) { /* ignore */ }
        // 腾讯：买一/卖一（五档），东财在 stock/get 不返回五档；并补齐内/外盘回退
        try {
          const t = await fetchTencent([toTxSymbol(secid)]);
          const d = t[secid.split('.')[1]];
          if (d && d.bids && d.asks) {
            bid1 = d.bids[0][0]; ask1 = d.asks[0][0];
            if (inner == null) inner = d.inner;   // 东财失败时用腾讯内盘
            if (outer == null) outer = d.outer;   // 东财/腾讯外盘
          }
        } catch (e2) { /* ignore */ }
        // 地区：主数据来自前端 ulist 的 f102（与行业 f100 同源，稳定）；此处仅作内存/磁盘命中兜底，不再发网络请求
        const region = regionCache.map.get(secid.split('.')[1]) || null;
        return [secid, { bid1, ask1, inner, outer, region }];
      }));
      const map = {}; results.forEach(([k, v]) => map[k] = v);
      res.json({ code: 0, map });
    } catch (e) { res.json({ code: 1, msg: e.message, map: {} }); }
  });

  app.get('/api/indices', async (_req, res) => {
    const path = `/api/qt/ulist.np/get?ut=${UT}&secids=1.000001,0.399001,0.399006,1.000688&fltt=2&invt=2&fields=f2,f3,f4,f12,f14`;
    try {
      const j = await fetchPush2(path);
      if (j.data && j.data.diff && j.data.diff.length) return res.json({ code: 0, list: j.data.diff });
      throw new Error('data empty');
    } catch (e) {
      try {
        const t = await fetchTencent(['sh000001', 'sz399001', 'sz399006', 'sh000688']);
        const defs = [['sh000001', '上证指数'], ['sz399001', '深证成指'], ['sz399006', '创业板指'], ['sh000688', '科创50']];
        const list = defs.filter(([c]) => t[c.slice(2)]).map(([c, name]) => {
          const d = t[c.slice(2)];
          return { f2: d.price, f3: d.pct, f4: d.chg, f12: c.slice(2), f14: name };
        });
        if (!list.length) throw new Error('tx data empty');
        res.json({ code: 0, source: 'tencent', list });
      } catch (e2) { res.json({ code: 1, msg: e.message + ' / ' + e2.message, list: [] }); }
    }
  });

  app.get('/api/search', async (req, res) => {
    const { input = '' } = req.query;
    if (!input.trim()) return res.json({ code: 0, list: [] });
    const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(input)}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=10`;
    try {
      const j = await fetchOnce(url);
      const items = (j.QuotationCodeTable && j.QuotationCodeTable.Data) || [];
      res.json({
        code: 0,
        list: items.map(i => {
          const secid = (i.MktNum === '1' ? '1.' : '0.') + i.Code;
          return { code: i.Code, name: i.Name, secid, mkt: i.MktNum, type: i.SecurityTypeName };
        }).filter(i => /^[0-9]{6}$/.test(i.code))
      });
    } catch (e) { res.json({ code: 1, msg: e.message, list: [] }); }
  });
};
