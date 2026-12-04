const fs = require('node:fs');
const path = require('node:path');
const { importUserData } = require('./import-user-data');

const root = path.resolve(__dirname, '..');
const fixture = path.join(root, 'tests', 'fixtures', 'three-users');
const defaultTarget = path.join(root, 'restored-data', 'demo-users');
const demoUsers = ['test_user_01', 'test_user_02', 'test_user_03'];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function assertExistingDemo(target) {
  const accounts = readJson(path.join(target, 'accounts.json'));
  const users = accounts && typeof accounts === 'object' && !Array.isArray(accounts) ? Object.keys(accounts).sort() : [];
  if (users.join('\n') !== [...demoUsers].sort().join('\n')) {
    throw new Error('目标数据目录已存在且不是演示账户目录，未覆盖原有数据：' + target);
  }
}

function ensureDemoData(target = process.env.PANPANLE_DEMO_DATA_DIR || defaultTarget) {
  const resolved = path.resolve(target);
  if (fs.existsSync(resolved)) {
    assertExistingDemo(resolved);
    return { created: false, target: resolved, users: demoUsers.length };
  }
  const report = importUserData(fixture, resolved);
  return { created: true, target: resolved, ...report };
}

if (require.main === module) {
  try {
    const result = ensureDemoData();
    console.log(result.created
      ? `演示账户已初始化：${result.target}`
      : `演示账户已存在，继续使用：${result.target}`);
    console.log('测试账户：test_user_01、test_user_02、test_user_03');
  } catch (error) {
    console.error('演示账户初始化停止：' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { defaultTarget, demoUsers, ensureDemoData };
