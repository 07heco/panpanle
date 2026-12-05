const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const cacheDir = path.resolve(process.env.PANPANLE_CACHE_DIR || root);
const offlineDir = path.resolve(process.env.PANPANLE_OFFLINE_DIR || path.join(root, 'public', 'data', 'offline'));
const marketDir = path.resolve(process.env.PANPANLE_MARKET_DATA_DIR || path.join(root, 'market-data'));
const hadoopDir = path.resolve(process.env.PANPANLE_HADOOP_INPUT_DIR || path.join(root, 'hadoop', 'input'));
const items = [];
const add = (level, name, detail) => items.push({ level, name, detail });
const readJson = file => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const hasFile = file => fs.existsSync(file) && fs.statSync(file).isFile();
const hasContent = file => hasFile(file) && fs.statSync(file).size > 0;
const hasDirectory = directory => fs.existsSync(directory) && fs.statSync(directory).isDirectory();

const universeFile = path.join(cacheDir, '.equity-universe.json');
if (!hasFile(universeFile)) add('err', '证券名单缓存', '缺少 .equity-universe.json');
else {
  const snapshot = readJson(universeFile);
  const securities = snapshot && snapshot.securities;
  const validMarkets = {
    SH: /^(60|68)\d{4}$/,
    SZ: /^(00|30)\d{4}$/,
    BJ: /^(?:[48]\d{5}|92\d{4})$/,
  };
  const valid = snapshot && snapshot.schemaVersion === 1 &&
    ['authoritative', 'provider-complete'].includes(snapshot.membershipCoverage) &&
    typeof snapshot.capturedAt === 'string' && Number.isFinite(Date.parse(snapshot.capturedAt)) &&
    Array.isArray(securities) && snapshot.total === securities.length;
  const seen = new Set();
  let invalidSecurity = false;
  for (const security of Array.isArray(securities) ? securities : []) {
    const key = `${security?.market}:${security?.code}`;
    if (!validMarkets[security?.market]?.test(String(security?.code || '')) ||
        !['active', 'inactive'].includes(security?.status) || seen.has(key)) {
      invalidSecurity = true;
      break;
    }
    seen.add(key);
  }
  if (!valid || invalidSecurity) add('err', '证券名单缓存', '缓存格式、完整度或成员记录无效');
  else add('ok', '证券名单缓存', `${snapshot.membershipCoverage}，${snapshot.total} 只，更新时间 ${snapshot.capturedAt}`);
}

const statsFile = path.join(offlineDir, 'daily_stats.json');
const topnDir = path.join(offlineDir, 'topn');
if (!hasFile(statsFile) || !readJson(statsFile)) add('err', '离线榜单', '缺少可解析的 daily_stats.json');
else if (!hasDirectory(topnDir) || !fs.readdirSync(topnDir).some(name => /^\d{4}\.json$/.test(name) && readJson(path.join(topnDir, name)))) add('err', '离线榜单', '缺少可解析的 topn 年度榜单文件');
else {
  const stats = readJson(statsFile);
  add('ok', '离线榜单', `目录已就绪，数据范围 ${Array.isArray(stats.range) ? stats.range.join(' 至 ') : '未记录'}`);
}

const histIndex = path.join(marketDir, 'hist-day.idx.json');
const histBin = path.join(marketDir, 'hist-day.bin');
const indexDir = path.join(marketDir, 'index-day');
if (!hasFile(histIndex) || !readJson(histIndex) || !hasContent(histBin)) add('err', '历史行情', '缺少有效 hist-day.idx.json 或非空 hist-day.bin');
else if (!hasDirectory(indexDir) || !fs.readdirSync(indexDir).some(name => /^\d\.\d+\.json$/.test(name) && readJson(path.join(indexDir, name)))) add('warn', '历史行情', '个股历史库存在，但 index-day 目录不完整');
else add('ok', '历史行情', '日线和指数历史库已就绪');

const manifestFile = path.join(hadoopDir, '_manifest.json');
const yearDirs = hasDirectory(hadoopDir) ? fs.readdirSync(hadoopDir).filter(name => /^year=\d{4}$/.test(name)) : [];
const manifest = readJson(manifestFile);
if (!manifest) add('err', 'Hadoop 输入', '缺少可解析的 _manifest.json');
else if (!yearDirs.some(directory => fs.readdirSync(path.join(hadoopDir, directory)).some(name => /^part-.*\.csv$/.test(name) && hasContent(path.join(hadoopDir, directory, name))))) add('err', 'Hadoop 输入', '缺少包含 CSV 数据的 year=YYYY 分区');
else add('ok', 'Hadoop 输入', `已发现 ${yearDirs.length} 个年度分区，数据范围 ${(manifest.dataRange || []).join(' 至 ') || '未记录'}`);

const json = process.argv.includes('--json');
const quiet = process.argv.includes('--quiet');
if (json) console.log(JSON.stringify({ cacheDir, universeFile, offlineDir, marketDir, hadoopDir, items, summary: {
  ok: items.filter(item => item.level === 'ok').length,
  warn: items.filter(item => item.level === 'warn').length,
  err: items.filter(item => item.level === 'err').length,
} }, null, 2));
else for (const item of items) if (!quiet || item.level !== 'ok') console.log(`${item.level.toUpperCase()} ${item.name}: ${item.detail}`);
process.exitCode = items.some(item => item.level === 'err') ? 1 : 0;
