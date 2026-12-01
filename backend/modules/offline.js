const path = require('node:path');
const fs = require('node:fs');

module.exports = function mountOffline(app, root) {
  const releases = path.resolve(process.env.PANPANLE_RELEASES_DIR || path.join(root, 'hadoop', 'releases'));
  const baseline = path.resolve(process.env.PANPANLE_OFFLINE_DIR || path.join(root, 'public', 'data', 'offline'));
  const batchPattern = /^job_[a-zA-Z0-9_-]+-[0-9a-f]{12}$/;
  function activeBatch() {
    try {
      const { batchId } = JSON.parse(fs.readFileSync(path.join(releases, 'current.json'), 'utf8'));
      return typeof batchId === 'string' && batchPattern.test(batchId) ? batchId : null;
    } catch {
      return null;
    }
  }
  app.get('/data/offline/batches/:batch/topn/:year.json', (req, res, next) => {
    if (!batchPattern.test(req.params.batch) || !/^\d{4}$/.test(req.params.year)) return next();
    res.sendFile(path.join(releases, req.params.batch, 'topn', req.params.year + '.json'), { maxAge: '1d', immutable: true });
  });
  app.get('/data/offline/:file(daily_stats|daily_topn).json', (req, res) => {
    const batch = activeBatch();
    res.sendFile(path.join(batch ? path.join(releases, batch) : baseline, req.params.file + '.json'), { headers: { 'Cache-Control': 'no-store' } });
  });
  app.get('/data/offline/topn/:year.json', (req, res, next) => {
    const batch = activeBatch();
    if (!/^\d{4}$/.test(req.params.year)) return next();
    res.sendFile(path.join(batch ? path.join(releases, batch) : baseline, 'topn', req.params.year + '.json'), { headers: { 'Cache-Control': 'no-store' } });
  });
};
