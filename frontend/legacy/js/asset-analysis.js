const AssetAnalysis = (() => {
  const element = id => document.getElementById(id);
  const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dayKey = time => Trade.marketClock(time).toISOString().slice(0, 10);
  const amount = value => money.format(value) + ' 元';
  const percent = value => value.toFixed(2) + '%';
  const clockLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const ratio = (value, base) => base > 0 ? (value / base - 1) * 100 : 0;
  let period = 'month';
  let metric = 'pct';
  let request = 0;
  let chart = null;

  function bounds(today) {
    const clock = Trade.marketClock();
    switch (period) {
      case 'day': return [today, today];
      case 'week':
        clock.setUTCDate(clock.getUTCDate() - (clock.getUTCDay() + 6) % 7);
        return [clock.toISOString().slice(0, 10), today];
      case 'month': return [today.slice(0, 7) + '-01', today];
      case 'previousMonth': {
        clock.setUTCDate(0);
        const end = clock.toISOString().slice(0, 10);
        return [end.slice(0, 7) + '-01', end];
      }
      case 'year': return [today.slice(0, 4) + '-01-01', today];
      case 'custom': return [element('asset-from').value, element('asset-to').value];
      default: return ['0000-01-01', today];
    }
  }

  function summarize(today, start, end) {
    const equity = [...Trade.state.equity].sort((a, b) => a.d.localeCompare(b.d));
    const prior = equity.filter(point => point.d < start).at(-1);
    const base = prior?.v ?? Trade.state.capital ?? Trade.DEFAULT_CAPITAL;
    const intraday = period === 'day' ? Trade.state.intraday.filter(point => dayKey(point.t) === today) : [];
    const points = intraday.length ? [...intraday] : equity.filter(point => point.d >= start && point.d <= end);
    if (start <= today && today <= end) {
      const total = Trade.totalAssets();
      const live = { d: today, v: total, r: total ? Trade.totalMarketValue() / total : 0 };
      if (intraday.length) points.push({ ...live, t: Date.now() });
      else if (points.at(-1)?.d === today) points[points.length - 1] = live;
      else points.push(live);
    }
    // Keep the prior close as the opening comparison for the selected period.
    return { points, base, prior, intraday: !!intraday.length };
  }

  async function benchmark(points, prior, today, intraday) {
    const secid = element('asset-benchmark').querySelector(':checked').value;
    if (intraday) {
      const result = await API.trends(secid);
      if (result.code !== 0 || !(result.preClose > 0)) return null;
      const ticks = (result.list || []).filter(row => row.time?.startsWith(today + ' ') && row.price > 0)
        .map(row => ({ t: Date.parse(row.time.slice(0, 16).replace(' ', 'T') + ':00+08:00'), price: row.price }))
        .filter(row => Number.isFinite(row.t)).sort((a, b) => a.t - b.t);
      if (!ticks.length) return null;
      const values = points.map(point => {
        const tick = ticks.findLast(row => row.t <= point.t);
        return tick ? ratio(tick.price, result.preClose) : null;
      });
      return values.at(-1) === null ? null : values;
    }
    const response = await API.kline(secid, '101', 500);
    const closes = new Map((response.code === 0 ? response.list || [] : [])
      .filter(row => Number.isFinite(row.timestamp) && row.close > 0)
      .map(row => [row.date || dayKey(row.timestamp), row.close]));
    const baseDate = prior?.d ?? [...closes.keys()].filter(date => date < points[0].d).sort().at(-1);
    const indexBase = closes.get(baseDate);
    if (!indexBase || !closes.has(points.at(-1).d)) return null;
    return points.map(point => closes.has(point.d) ? ratio(closes.get(point.d), indexBase) : null);
  }

  function draw() {
    const extremeValues = element('asset-extreme-values');
    extremeValues.hidden = !chart || !element('asset-show-extremes').checked;
    const canvas = element('asset-chart');
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    if (!chart?.account.length) return;
    const { account, index, ends } = chart;
    const inset = { left: 62, top: 14, right: 12, bottom: 24 };
    const values = [...account, ...index].filter(value => value !== null);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const y = value => inset.top + (high - value) / (high - low || 1) * (height - inset.top - inset.bottom);
    const x = i => inset.left + i / Math.max(1, account.length - 1) * (width - inset.left - inset.right);
    ctx.strokeStyle = '#23262d';
    for (let i = 0; i <= 4; i++) {
      const lineY = inset.top + (height - inset.top - inset.bottom) * i / 4;
      ctx.beginPath();
      ctx.moveTo(inset.left, lineY);
      ctx.lineTo(width - inset.right, lineY);
      ctx.stroke();
    }
    ctx.font = '11px sans-serif';
    ctx.fillStyle = '#aebbd0';
    ctx.fillText(metric === 'pct' ? percent(high) : fmtAmount(high), 4, inset.top + 4);
    if (low !== high) ctx.fillText(metric === 'pct' ? percent(low) : fmtAmount(low), 4, height - inset.bottom);
    ctx.fillText(ends[0], inset.left, height - 5);
    ctx.textAlign = 'right';
    ctx.fillText(ends[1], width - inset.right, height - 5);
    function trace(series, color) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      let connected = false;
      series.forEach((value, i) => {
        if (value === null) { connected = false; return; }
        if (connected) ctx.lineTo(x(i), y(value));
        else ctx.moveTo(x(i), y(value));
        connected = true;
      });
      ctx.stroke();
    }
    trace(account, '#f87171');
    trace(index, '#60a5fa');
    if (!extremeValues.hidden) {
      // The opening comparison is outside the selected points.
      let highest = 1;
      let lowest = 1;
      for (let i = 2; i < account.length; i++) {
        if (account[i] > account[highest]) highest = i;
        if (account[i] < account[lowest]) lowest = i;
      }
      const format = metric === 'pct' ? percent : amount;
      extremeValues.textContent = '最高 ' + format(account[highest]) + ' · 最低 ' + format(account[lowest]);
      ctx.fillStyle = '#facc15';
      for (const i of new Set([highest, lowest])) {
        ctx.beginPath();
        ctx.arc(x(i), y(account[i]), 3, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }

  async function refresh() {
    const id = ++request;
    chart = null;
    draw();
    const status = element('asset-status');
    const selectedPeriod = element('asset-period').querySelector('[aria-pressed="true"]').textContent;
    element('asset-period-label').textContent = selectedPeriod + '盈亏（元）';
    element('asset-benchmark-name').textContent = element('asset-benchmark').querySelector(':checked').labels[0].textContent.trim();
    for (const id of ['asset-pnl', 'asset-return', 'asset-index-return', 'asset-value', 'asset-exposure', 'asset-drawdown']) {
      element(id).textContent = '—';
    }
    const today = Trade.todayStr();
    const [start, end] = bounds(today);
    if (!start || !end || start > end) {
      status.textContent = '请选择有效的开始和结束日期。';
      return;
    }
    const { points, base, prior, intraday } = summarize(today, start, end);
    if (!points.length) {
      status.textContent = '所选区间暂无净值快照。';
      return;
    }
    const latest = points.at(-1);
    const change = latest.v - base;
    const pct = ratio(latest.v, base);
    let peak = base;
    let drawdown = 0;
    for (const point of points) {
      peak = Math.max(peak, point.v);
      drawdown = Math.max(drawdown, -ratio(point.v, peak));
    }
    element('asset-pnl').textContent = amount(change);
    element('asset-return').textContent = percent(pct);
    element('asset-exposure').textContent = latest.r == null ? '—' : percent(latest.r * 100);
    element('asset-drawdown').textContent = percent(drawdown);
    const labels = { pct: '期末收益率', pnl: '期末盈亏金额', total: '期末总资产' };
    element('asset-value-label').textContent = labels[metric];
    element('asset-value').textContent = metric === 'pct' ? percent(pct) : amount(metric === 'pnl' ? change : latest.v);
    const accountValues = [base, ...points.map(point => point.v)].map(value =>
      metric === 'pct' ? ratio(value, base) : metric === 'pnl' ? value - base : value
    );
    const periodStart = ['month', 'previousMonth'].includes(period) ? start : (prior?.d || points[0].d);
    const ends = intraday ? [clockLabel.format(points[0].t), clockLabel.format(latest.t)] : [periodStart, latest.d];
    chart = { account: accountValues, index: [], ends };
    draw();
    if (intraday && UserMod.isLogin()) {
      void (async () => { try {
        const server = await UserMod.call('asset-intraday', { token: UserMod.token(), day: today });
        if (server.code === 0 && server.points?.length && id === request && element('asset-analysis').open) {
          const merged = server.points.filter(point => !point.partial).map(point => ({ t: point.t, v: point.v, r: point.r }));
          if (merged.length) {
            const values = [base, ...merged.map(point => point.v)];
            chart.account = values.map(value => metric === 'pct' ? ratio(value, base) : metric === 'pnl' ? value - base : value);
            chart.ends = [clockLabel.format(merged[0].t), clockLabel.format(merged.at(-1).t)];
            const benchmark = (server.benchmark || []).map(point => Number(point.benchmark)).filter(Number.isFinite);
            if (benchmark.length) {
              const first = benchmark[0];
              const returns = benchmark.map(value => ratio(value, first));
              chart.index = [0, ...returns];
              element('asset-index-return').textContent = percent(returns.at(-1));
            }
            const latestServer = merged.at(-1);
            const serverChange = latestServer.v - base;
            const serverPct = ratio(latestServer.v, base);
            element('asset-pnl').textContent = amount(serverChange);
            element('asset-return').textContent = percent(serverPct);
            element('asset-exposure').textContent = latestServer.r == null ? '—' : percent(latestServer.r * 100);
            draw();
          }
        }
      } catch { /* retain local intraday fallback */ } })();
    }
    status.textContent = '正在读取对标指数行情…';
    try {
      const values = await benchmark(points, prior, today, intraday);
      if (id !== request || !element('asset-analysis').open) return;
      if (!values) {
        status.textContent = '对标指数缺少区间端点行情。红线为账户净值。';
        return;
      }
      element('asset-index-return').textContent = percent(values.at(-1));
      if (metric === 'pct') chart.index = [0, ...values];
      status.textContent = metric === 'pct' ? '红线为账户，蓝线为对标指数。' : '红线为账户净值。';
      draw();
    } catch {
      if (id === request) status.textContent = '对标指数暂时不可用。红线为账户净值。';
    }
  }

  const dialog = element('asset-analysis');
  function bindGroup(id, key, select) {
    const group = element(id);
    group.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      group.querySelectorAll('button').forEach(item => item.setAttribute('aria-pressed', item === button));
      select(button.dataset[key]);
      void refresh();
    });
  }
  bindGroup('asset-period', 'period', value => {
    period = value;
    element('asset-custom').classList.toggle('hidden', period !== 'custom');
  });
  bindGroup('asset-metrics', 'metric', value => { metric = value; });
  element('asset-show-extremes').addEventListener('change', draw);
  for (const id of ['asset-from', 'asset-to', 'asset-benchmark']) element(id).addEventListener('change', refresh);
  window.addEventListener('resize', () => { if (dialog.open) draw(); });
  return {
    open() {
      if (!Trade.canEdit()) {
        UserMod.toast('模拟盘存档正在同步，请稍后重试');
        return;
      }
      if (!dialog.open) dialog.showModal();
      return refresh();
    },
    close() { if (dialog.open) dialog.close(); },
  };
})();
