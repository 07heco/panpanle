const fs = require('node:fs');
function createEquityScheduler({ rebuild, state = {}, now = () => new Date(), lockPath, lockStaleMs = 30 * 60 * 1000, log = () => {} } = {}) {
  let running = false;
  async function tick() {
    if (running || typeof rebuild !== 'function') return { skipped: true };
    const current = now();
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(current);
    const get = type => parts.find(item => item.type === type)?.value;
    const day = `${get('year')}-${get('month')}-${get('day')}`;
    const hour = Number(get('hour')) * 100 + Number(get('minute'));
    if (['Sat', 'Sun'].includes(get('weekday')) || hour < 1505 || state.lastDay === day) return { skipped: true, day };
    running = true;
    let lock;
    try {
      if (lockPath) {
        fs.mkdirSync(require('node:path').dirname(lockPath), { recursive: true });
        try { lock = fs.openSync(lockPath, 'wx'); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          let stale = false;
          try { stale = Date.now() - fs.statSync(lockPath).mtimeMs > lockStaleMs; } catch {}
          if (!stale) return { skipped: true, day, reason: 'locked' };
          const stalePath = `${lockPath}.stale-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          try { fs.renameSync(lockPath, stalePath); }
          catch { return { skipped: true, day, reason: 'locked' }; }
          try { lock = fs.openSync(lockPath, 'wx'); }
          catch { try { fs.unlinkSync(stalePath); } catch {} return { skipped: true, day, reason: 'locked' }; }
          try { fs.unlinkSync(stalePath); } catch {}
        }
      }
      const result = await rebuild({ day, write: true }); state.lastDay = day; return { skipped: false, day, result };
    } catch (error) { log({ day, error: error.message }); return { skipped: false, day, error: error.message }; }
    finally { if (lock) { try { fs.closeSync(lock); } catch {} try { fs.unlinkSync(lockPath); } catch {} } running = false; }
  }
  function start(interval = 5 * 60 * 1000) { const timer = setInterval(() => { void tick(); }, interval); timer.unref?.(); return timer; }
  return { tick, start, isRunning: () => running };
}

module.exports = { createEquityScheduler };
