// 左侧「超宽行情表」栏目定义
// 列名与顺序参照通达信 7 张栏目截图（同一张表横向滚动的连续片段）：
//   ① 竞价资金 ② 扩展行情 ③ 技术形态 ④ 股本财务 ⑤ 财务报表 ⑥ 财务指标 ⑦ 基本面
// 前置一组「基础行情」保留原有列。代码 / 名称两列固定，其余随横向滚动条滚动。
// fmt 说明见 app.js 的 wlFmt()。w 为该列最小宽度（px）。
const WL_GROUPS = [
  { id: 'base',    label: '基础行情' },
  { id: 'auction', label: '竞价资金' },
  { id: 'extend',  label: '扩展行情' },
  { id: 'tech',    label: '技术形态' },
  { id: 'equity',  label: '股本财务' },
  { id: 'report',  label: '财务报表' },
  { id: 'ratio',   label: '财务指标' },
  { id: 'profile', label: '基本面' }
];

const WL_COLS = [
  // ---------- 基础行情（原有列） ----------
  { k: 'code',        label: '代码',       g: 'base', fmt: 'code',   w: 68,  fixed: 1 },
  { k: 'name',        label: '名称',       g: 'base', fmt: 'name',   w: 94,  fixed: 2 },
  { k: 'pct',         label: '涨幅%',      g: 'base', fmt: 'pct' },
  { k: 'price',       label: '现价',       g: 'base', fmt: 'price' },
  { k: 'chg',         label: '涨跌',       g: 'base', fmt: 'chg' },
  { k: 'bid1',        label: '买价',       g: 'base', fmt: 'price' },
  { k: 'ask1',        label: '卖价',       g: 'base', fmt: 'price' },
  { k: 'volume',      label: '总量',       g: 'base', fmt: 'vol' },
  { k: 'now',         label: '现量',       g: 'base', fmt: 'vol' },
  { k: 'speed',       label: '涨速%',      g: 'base', fmt: 'pct' },
  { k: 'turnover',    label: '换手%',      g: 'base', fmt: 'pct0' },
  { k: 'open',        label: '今开',       g: 'base', fmt: 'price' },
  { k: 'high',        label: '最高',       g: 'base', fmt: 'price' },
  { k: 'low',         label: '最低',       g: 'base', fmt: 'price' },
  { k: 'preClose',    label: '昨收',       g: 'base', fmt: 'plain' },
  { k: 'peDynamic',   label: '市盈(动)',   g: 'base', fmt: 'num' },
  { k: 'amount',      label: '总金额',     g: 'base', fmt: 'amount' },
  { k: 'volRatio',    label: '量比',       g: 'base', fmt: 'num' },
  { k: 'avg',         label: '均价',       g: 'base', fmt: 'price' },
  { k: 'industry',    label: '细分行业',   g: 'base', fmt: 'text', w: 110 },
  { k: 'region',      label: '地区',       g: 'base', fmt: 'text', w: 92 },
  { k: 'innerVol',    label: '内盘',       g: 'base', fmt: 'vol' },
  { k: 'outerVol',    label: '外盘',       g: 'base', fmt: 'vol' },
  { k: 'ratio',       label: '内外比',     g: 'base', fmt: 'num' },

  // ---------- ① 竞价资金 ----------
  { k: 'premium',          label: '溢价%',        g: 'auction', fmt: 'pct',    na: 1 },
  { k: 'bidVol',           label: '买量',          g: 'auction', fmt: 'vol' },
  { k: 'askVol',           label: '卖量',          g: 'auction', fmt: 'vol' },
  { k: 'unmatchVol',       label: '未匹配量',      g: 'auction', fmt: 'volSigned' },
  { k: 'weibi',            label: '委比%',         g: 'auction', fmt: 'pct' },
  { k: 'volSpeed',         label: '量涨速%',       g: 'auction', fmt: 'pct',    na: 1 },
  { k: 'shortTurn',        label: '短换手%',       g: 'auction', fmt: 'pct0',   na: 1 },
  { k: 'amt2min',          label: '2分钟金额',     g: 'auction', fmt: 'amount', na: 1 },
  { k: 'mainNet',          label: '主力净额',      g: 'auction', fmt: 'amountSigned' },
  { k: 'mainNetPct',       label: '主力净比%',     g: 'auction', fmt: 'pct' },
  { k: 'prevAmount',       label: '昨成交额',      g: 'auction', fmt: 'amount' },
  { k: 'openAmount',       label: '开盘金额',      g: 'auction', fmt: 'amount', na: 1 },
  { k: 'openGrab',         label: '开盘抢筹%',     g: 'auction', fmt: 'pct',    na: 1 },
  { k: 'openVsPrev',       label: '开盘昨比%',     g: 'auction', fmt: 'pct',    na: 1 },
  { k: 'openSealVsPrev',   label: '开盘昨封比%',   g: 'auction', fmt: 'pct',    na: 1, w: 100 },
  { k: 'openVolRatio',     label: '开盘量比',      g: 'auction', fmt: 'num',    na: 1 },
  { k: 'openTurnZ',        label: '开盘换手Z',     g: 'auction', fmt: 'pct0',   na: 1 },
  { k: 'auctionLimitBuy',  label: '竞价涨停买',    g: 'auction', fmt: 'text',   na: 1, w: 100 },
  { k: 'auctionVsPrev',    label: '竞价昨比',      g: 'auction', fmt: 'pct',    na: 1 },
  { k: 'sealRatio',        label: '封成比',        g: 'auction', fmt: 'num',    na: 1 },
  { k: 'xlNet',            label: '超大单净额',    g: 'auction', fmt: 'amountSigned', w: 104 },
  { k: 'dlNet',            label: '大单净额',      g: 'auction', fmt: 'amountSigned' },
  { k: 'zlNet',            label: '中单净额',      g: 'auction', fmt: 'amountSigned' },
  { k: 'smallNet',         label: '小单净额',      g: 'auction', fmt: 'amountSigned' },

  // ---------- ② 扩展行情 ----------
  { k: 'sealAmount',   label: '封单额',      g: 'extend', fmt: 'amount', na: 1 },
  { k: 'floatShares',  label: '流通股(亿)',  g: 'extend', fmt: 'shares' },
  { k: 'floatCap',     label: '流通市值',    g: 'extend', fmt: 'amount' },
  { k: 'totalCap',     label: 'AB股总市值',  g: 'extend', fmt: 'amount', w: 104 },
  { k: 'strength',     label: '强弱度%',     g: 'extend', fmt: 'pct' },
  { k: 'active',       label: '活跃度',      g: 'extend', fmt: 'pct0' },
  { k: 'upDays',       label: '连涨天',      g: 'extend', fmt: 'int' },
  { k: 'pct1',         label: '昨涨幅%',     g: 'extend', fmt: 'pct' },
  { k: 'pct3',         label: '3日涨幅%',    g: 'extend', fmt: 'pct' },
  { k: 'pct5',         label: '5日涨幅%',    g: 'extend', fmt: 'pct' },
  { k: 'pct10',        label: '10日涨幅%',   g: 'extend', fmt: 'pct' },
  { k: 'pct20',        label: '20日涨幅%',   g: 'extend', fmt: 'pct' },
  { k: 'pct30',        label: '30日涨幅%',   g: 'extend', fmt: 'pct' },
  { k: 'pct60',        label: '60日涨幅%',   g: 'extend', fmt: 'pct' },
  { k: 'pctYear',      label: '一年涨幅%',   g: 'extend', fmt: 'pct' },
  { k: 'pctMonth',     label: '月初至今%',   g: 'extend', fmt: 'pct', w: 98 },
  { k: 'pctYtd',       label: '年初至今%',   g: 'extend', fmt: 'pct', w: 98 },
  { k: 'yearAmp',      label: '年振幅%',     g: 'extend', fmt: 'pct0' },

  // ---------- ③ 技术形态 ----------
  { k: 'limitUpDays',  label: '年涨停天',     g: 'tech', fmt: 'int' },
  { k: 'floatSharesZ', label: '流通股本Z',    g: 'tech', fmt: 'shares' },
  { k: 'turnoverZ',    label: '换手Z',        g: 'tech', fmt: 'pct0' },
  { k: 'floatCapZ',    label: '流通市值Z',    g: 'tech', fmt: 'amount' },
  { k: 'capChange',    label: '市值增减',     g: 'tech', fmt: 'amountSigned' },
  { k: 'peTTM',        label: '市盈(TTM)',    g: 'tech', fmt: 'num', w: 96 },
  { k: 'peStatic',     label: '市盈(静)',     g: 'tech', fmt: 'num' },
  { k: 'beta',         label: '贝塔系数',     g: 'tech', fmt: 'num' },
  { k: 'ma5Dist',      label: '距5日线%',     g: 'tech', fmt: 'pct' },
  { k: 'hint',         label: '近日指标提示', g: 'tech', fmt: 'text', w: 104 },
  { k: 'shortForm',    label: '短期形态',     g: 'tech', fmt: 'form' },
  { k: 'midForm',      label: '中期形态',     g: 'tech', fmt: 'form' },
  { k: 'longForm',     label: '长期形态',     g: 'tech', fmt: 'form' },
  { k: 'openPct',      label: '开盘%',        g: 'tech', fmt: 'pct' },
  { k: 'highPct',      label: '最高%',        g: 'tech', fmt: 'pct' },
  { k: 'lowPct',       label: '最低%',        g: 'tech', fmt: 'pct' },
  { k: 'avgPct',       label: '均涨幅%',      g: 'tech', fmt: 'pct' },
  { k: 'pullbackPct',  label: '回头波%',      g: 'tech', fmt: 'pct0' },

  // ---------- ④ 股本财务 ----------
  { k: 'attackPct',     label: '攻击波%',      g: 'equity', fmt: 'pct0' },
  { k: 'financeUpdate', label: '财务更新',      g: 'equity', fmt: 'date', w: 94 },
  { k: 'listDate',      label: '上市日期',      g: 'equity', fmt: 'date', w: 94 },
  { k: 'totalShares',   label: '总股本(亿)',    g: 'equity', fmt: 'shares' },
  { k: 'aFreeShares',   label: 'B/A股(亿)',     g: 'equity', fmt: 'shares' },
  { k: 'hShares',       label: 'H股(亿)',       g: 'equity', fmt: 'shares', na: 1 },
  { k: 'reportName',    label: '报告期',        g: 'equity', fmt: 'text', w: 96 },
  { k: 'totalAssets',   label: '总资产(亿)',    g: 'equity', fmt: 'yi' },
  { k: 'netAssets',     label: '净资产(亿)',    g: 'equity', fmt: 'yi' },
  { k: 'minorityEquity',label: '少数股权(亿)',  g: 'equity', fmt: 'yi', w: 100 },
  { k: 'debtRatio',     label: '资产负债率%',   g: 'equity', fmt: 'pct0', w: 100 },
  { k: 'currentAssets', label: '流动资产(亿)',  g: 'equity', fmt: 'yi' },
  { k: 'fixedAsset',    label: '固定资产(亿)',  g: 'equity', fmt: 'yi' },
  { k: 'intangibleAsset',label:'无形资产(亿)',  g: 'equity', fmt: 'yi' },
  { k: 'currentLiab',   label: '流动负债(亿)',  g: 'equity', fmt: 'yi' },
  { k: 'monetaryFunds', label: '货币资金(亿)',  g: 'equity', fmt: 'yi' },

  // ---------- ⑤ 财务报表 ----------
  { k: 'inventory',          label: '存货(亿)',       g: 'report', fmt: 'yi' },
  { k: 'accountsRece',       label: '应收账款(亿)',   g: 'report', fmt: 'yi', w: 100 },
  { k: 'contractLiab',       label: '合同负债(亿)',   g: 'report', fmt: 'yi' },
  { k: 'capitalReserve',     label: '资本公积金(亿)', g: 'report', fmt: 'yi', w: 108 },
  { k: 'revenue',            label: '营业收入(亿)',   g: 'report', fmt: 'yi' },
  { k: 'opCost',             label: '营业成本(亿)',   g: 'report', fmt: 'yi' },
  { k: 'opProfit',           label: '营业利润(亿)',   g: 'report', fmt: 'yi' },
  { k: 'investIncome',       label: '投资收益(亿)',   g: 'report', fmt: 'yi' },
  { k: 'totalProfit',        label: '利润总额(亿)',   g: 'report', fmt: 'yi' },
  { k: 'taxProfit',          label: '税后利润(亿)',   g: 'report', fmt: 'yi' },
  { k: 'netProfit',          label: '净利润(亿)',     g: 'report', fmt: 'yi' },
  { k: 'deductNetProfit',    label: '扣非净利润(亿)', g: 'report', fmt: 'yi', w: 108 },
  { k: 'undistributedProfit',label: '未分利润(亿)',   g: 'report', fmt: 'yi' },
  { k: 'operatingCash',      label: '经营现金流(亿)', g: 'report', fmt: 'yi', w: 108 },

  // ---------- ⑥ 财务指标 ----------
  { k: 'totalCash',     label: '总现金流(亿)',  g: 'ratio', fmt: 'yi' },
  { k: 'holderNum',     label: '股东人数',      g: 'ratio', fmt: 'int0' },
  { k: 'avgHoldNum',    label: '人均持股',      g: 'ratio', fmt: 'int0' },
  { k: 'avgMarketCap',  label: '人均市值',      g: 'ratio', fmt: 'amount' },
  { k: 'profitYoy',     label: '利润同比%',     g: 'ratio', fmt: 'pct' },
  { k: 'revenueYoy',    label: '收入同比%',     g: 'ratio', fmt: 'pct' },
  { k: 'pb',            label: '市净率',        g: 'ratio', fmt: 'num' },
  { k: 'pcf',           label: '市现率',        g: 'ratio', fmt: 'num' },
  { k: 'ps',            label: '市销率',        g: 'ratio', fmt: 'num' },
  { k: 'dividendYield', label: '股息率%',       g: 'ratio', fmt: 'pct0', na: 1 },
  { k: 'eps',           label: '每股收益',      g: 'ratio', fmt: 'num' },
  { k: 'bps',           label: '每股净资',      g: 'ratio', fmt: 'num' },
  { k: 'mgzbgj',        label: '每股公积',      g: 'ratio', fmt: 'num' },
  { k: 'mgwfplr',       label: '每股未分配',    g: 'ratio', fmt: 'num', w: 100 },
  { k: 'mgjyxjje',      label: '每股现金流',    g: 'ratio', fmt: 'num' },
  { k: 'equityRatio',   label: '权益比%',       g: 'ratio', fmt: 'pct0' },
  { k: 'roe',           label: '净益率%',       g: 'ratio', fmt: 'pct0' },

  // ---------- ⑦ 基本面 ----------
  { k: 'grossMargin', label: '毛利率%',      g: 'profile', fmt: 'pct0' },
  { k: 'opMargin',    label: '营业利润率%',  g: 'profile', fmt: 'pct0', w: 100 },
  { k: 'netMargin',   label: '净利润率%',    g: 'profile', fmt: 'pct0' },
  { k: 'rdExpense',   label: '研发费用(亿)', g: 'profile', fmt: 'yi' },
  { k: 'staffNum',    label: '员工人数',     g: 'profile', fmt: 'int0' },
  { k: 'issueType',   label: '发行类型',     g: 'profile', fmt: 'text', na: 1 },
  { k: 'tradeCode',   label: '交易代码',     g: 'profile', fmt: 'text' },
  { k: 'selfDate',    label: '自选日',       g: 'profile', fmt: 'date' },
  { k: 'selfPrice',   label: '自选价',       g: 'profile', fmt: 'num' },
  { k: 'selfReturn',  label: '自选收益%',    g: 'profile', fmt: 'pct' },
  { k: 'holdDate',    label: '持股日',       g: 'profile', fmt: 'date' },
  { k: 'holdCost',    label: '成本价',       g: 'profile', fmt: 'num' },
  { k: 'holdReturn',  label: '持仓收益%',    g: 'profile', fmt: 'pct' },
  { k: 'note',        label: '说明',         g: 'profile', fmt: 'text', na: 1 }
];

// 列宽：优先用显式 w，否则按标签字符宽度估算，保证中文列名不被省略号截断
function wlColWidth(c) {
  if (c.w) return c.w;
  let px = 0;
  for (const ch of c.label) px += /[\u4e00-\u9fa5]/.test(ch) ? 12 : (/[A-Za-z0-9%().\-]/.test(ch) ? 7 : 9);
  return Math.max(84, Math.ceil(px) + 22);
}

// 分组首列在 WL_COLS 中的下标，供顶部栏目导航快速定位
const WL_GROUP_START = {};
WL_GROUPS.forEach(g => { WL_GROUP_START[g.id] = WL_COLS.findIndex(c => c.g === g.id); });

// 仅前端可派生 / 本地记录的字段
function wlDerive(d) {
  const x = Object.assign({}, d);
  const now = new Date();
  const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const [hour, minute] = clock.split(':').map(Number);
  const clockMinutes = hour * 60 + minute;
  const tradingTime = (clockMinutes >= 570 && clockMinutes <= 690) || (clockMinutes >= 780 && clockMinutes <= 900);
  x.halted = tradingTime && x.price > 0
    && Number(x.volume || 0) === 0 && Number(x.amount || 0) === 0;
  x.avg = (d.amount > 0 && d.volume > 0) ? d.amount / (d.volume * 100) : null;
  x.ratio = (d.innerVol != null && d.outerVol > 0) ? d.innerVol / d.outerVol : null;
  x.tradeCode = d.code || null;
  return x;
}
