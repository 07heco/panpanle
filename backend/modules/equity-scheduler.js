function createEquityScheduler({ rebuild, state, now = () => new Date() } = {}) {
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
    try { const result = await rebuild({ day, write: true }); state.lastDay = day; return { skipped: false, day, result }; }
    finally { running = false; }
  }
  function start(interval = 5 * 60 * 1000) { const timer = setInterval(() => { void tick(); }, interval); timer.unref?.(); return timer; }
  return { tick, start, isRunning: () => running };
}

module.exports = { createEquityScheduler };
