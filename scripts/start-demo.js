const path = require('node:path');
const { spawn } = require('node:child_process');
const { ensureDemoData } = require('./setup-demo-users');

const root = path.resolve(__dirname, '..');

try {
  const { target } = ensureDemoData();
  const env = {
    ...process.env,
    PANPANLE_DATA_DIR: target,
    PANPANLE_CACHE_DIR: path.join(root, 'restored-data', 'demo-users-cache'),
    PANPANLE_DISABLE_EQUITY_SCHEDULER: '1',
  };
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: false,
  });
  child.once('error', error => {
    console.error('演示服务启动失败：' + error.message);
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
  });
} catch (error) {
  console.error('演示服务启动停止：' + error.message);
  process.exitCode = 1;
}
