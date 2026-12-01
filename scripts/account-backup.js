const fs = require('node:fs');
const path = require('node:path');

const [action, sourceArg, targetArg] = process.argv.slice(2);
if (!['backup', 'restore'].includes(action) || !sourceArg || !targetArg) {
  console.error('Usage: node scripts/account-backup.js backup|restore <source-dir> <new-target-dir>');
  process.exit(2);
}

const source = fs.realpathSync(sourceArg);
const target = path.resolve(targetArg);
const relative = path.relative(source, target);
if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
  throw new Error('Target must be outside the source directory');
}
if (!fs.statSync(source).isDirectory() || fs.existsSync(target)) {
  throw new Error('Use an existing source directory and a new destination');
}
fs.mkdirSync(target, { mode: 0o700 });
const names = ['accounts.json', 'sessions.json', 'state', 'trade'];
for (const name of names) {
  const from = path.join(source, name);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(target, name), { recursive: true, errorOnExist: true, force: false });
}
console.log((action === 'backup' ? 'Backup saved: ' : 'Data restored: ') + target);
