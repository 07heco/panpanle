const fs = require('node:fs');
const path = require('node:path');

function createCommunityAnalyticsScheduler({ rebuild, lockPath, lockStaleMs = 2 * 60 * 60 * 1000, log = () => {} } = {}) {
  let running = false;
  async function tick() {
    if (running || typeof rebuild !== 'function') return { skipped: true, reason: 'running' };
    running = true;
    let lock;
    try {
      if (lockPath) {
        fs.mkdirSync(path.dirname(lockPath), { recursive: true });
        try { lock = fs.openSync(lockPath, 'wx'); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          let stale = false;
          try { stale = Date.now() - fs.statSync(lockPath).mtimeMs > lockStaleMs; } catch {}
          if (!stale) return { skipped: true, reason: 'locked' };
          const stalePath = `${lockPath}.stale-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          try { fs.renameSync(lockPath, stalePath); } catch { return { skipped: true, reason: 'locked' }; }
          try { lock = fs.openSync(lockPath, 'wx'); }
          catch { try { fs.unlinkSync(stalePath); } catch {} return { skipped: true, reason: 'locked' }; }
          try { fs.unlinkSync(stalePath); } catch {}
        }
      }
      return { ok: true, result: await rebuild() };
    } catch (error) {
      log({ ts: Date.now(), error: error.message });
      return { ok: false, error: error.message };
    } finally {
      if (lock) { try { fs.closeSync(lock); } catch {} try { fs.unlinkSync(lockPath); } catch {} }
      running = false;
    }
  }
  function start(interval = 60 * 60 * 1000) {
    const timer = setInterval(() => { void tick(); }, interval);
    timer.unref?.();
    return timer;
  }
  return { tick, start, isRunning: () => running };
}

module.exports = { createCommunityAnalyticsScheduler };
