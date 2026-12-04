const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const project = path.resolve(__dirname, '..', '..');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, ...options });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `${command} exited ${code}`)));
  });
}

function validateStats(file) {
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (result.version !== 1 || result.engine !== 'local-mapreduce' || !Array.isArray(result.scopes) || !Array.isArray(result.hotPosts)) {
    throw new Error('community statistics output is invalid');
  }
  return result;
}

function publish(source, destination) {
  const backup = destination + '.previous-' + process.pid;
  let movedOld = false;
  try {
    if (fs.existsSync(destination)) {
      fs.renameSync(destination, backup);
      movedOld = true;
    }
    fs.renameSync(source, destination);
    if (movedOld) fs.rmSync(backup, { force: true });
  } catch (error) {
    if (movedOld && !fs.existsSync(destination)) {
      try { fs.renameSync(backup, destination); } catch {}
    }
    throw error;
  }
}

async function runCommunityAnalytics({ dataDir, python = process.env.PANPANLE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3') }) {
  const directory = path.resolve(dataDir);
  const snapshot = path.join(directory, 'community.json');
  if (!fs.existsSync(snapshot)) return { skipped: true, reason: 'snapshot-missing' };
  const work = fs.mkdtempSync(path.join(directory, '.community-analysis-'));
  try {
    const exportScript = path.join(project, 'scripts', 'export-community-events.js');
    const runner = path.join(project, 'hadoop', 'community', 'run_local.py');
    const input = path.join(work, 'events.jsonl');
    const stats = path.join(work, 'community-stats.json');
    await run(process.execPath, [exportScript, '--input', snapshot, '--output', work]);
    await run(process.execPath, [exportScript, '--check', work]);
    await run(python, [runner, '--input', input, '--output', stats]);
    validateStats(stats);
    const destination = path.join(directory, 'community-stats.json');
    publish(stats, destination);
    return { skipped: false, stats: validateStats(destination) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { runCommunityAnalytics, validateStats };
