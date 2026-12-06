const express = require('express');
const path = require('node:path');
const { existsSync } = require('node:fs');
const backend = require('./backend/server');

const frontend = path.join(__dirname, 'frontend');
const dist = path.join(frontend, 'dist');
const legacy = path.join(frontend, 'legacy');
const staticOptions = {
  setHeaders(res, file) {
    if (/\.(html|css|m?js)$/.test(file) && !file.includes(path.join('data-center', 'assets') + path.sep)) {
      res.setHeader('Cache-Control', 'no-store');
    }
  },
};

backend.app.get('/', (req, res) => {
  if (req.query.view || req.query.secid) {
    res.redirect(302, '/terminal/' + req.url.slice(1));
    return;
  }
  res.sendFile(path.join(legacy, 'home.html'), { headers: { 'Cache-Control': 'no-store' } });
});
backend.app.get('/terminal-shell.html', (_req, res) => {
  res.sendFile(path.join(legacy, 'index.html'), { headers: { 'Cache-Control': 'no-store' } });
});
backend.app.use(express.static(dist, staticOptions));
backend.app.get(['/data-center/', '/terminal/', '/account/', '/history/', '/market/', '/community/', '/returns/'], (_req, res) => {
  res.status(503).type('text').send('请执行 npm run build:web 生成新版页面。经典终端仍可从 / 打开。');
});
backend.app.get('/js/password-hash.mjs', (_req, res) => {
  res.sendFile(path.join(frontend, 'password-hash.mjs'), { headers: { 'Cache-Control': 'no-store' } });
});
backend.app.use(express.static(legacy, staticOptions));

if (require.main === module) {
  backend.startServer()
    .then(address => console.log('盘盘乐已启动: http://localhost:' + address.port))
    .catch(error => { console.error('服务启动失败:', error.message); process.exitCode = 1; });
}

module.exports = { ...backend, hasBuiltFrontend: () => existsSync(path.join(dist, 'terminal', 'index.html')) };
