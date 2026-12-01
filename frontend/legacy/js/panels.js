// 底部面板：排行榜（板块/选股/模拟交易已上移至行情报价顶部标签，板块模块已删除）
// 客户端排序（代码/名称这类服务端排不了的列）
function sortRows(list, key, dir) {
  const arr = list.slice();
  arr.sort((a, b) => {
    let x = a[key], y = b[key];
    if (key === 'f12' || key === 'f14' || key === 'f128' || key === 'name' || key === 'leader') {
      x = String(x == null ? '' : x); y = String(y == null ? '' : y);
      return dir === 1 ? x.localeCompare(y, 'zh') : y.localeCompare(x, 'zh');
    }
    x = parseFloat(x); y = parseFloat(y);
    if (isNaN(x)) x = -Infinity;
    if (isNaN(y)) y = -Infinity;
    return dir === 1 ? x - y : y - x;
  });
  return arr;
}

// 表头：data-sort + 排序箭头
function thHtml(key, label, sortKey, sortDir) {
  const on = sortKey === key;
  const arrow = on ? (sortDir === 1 ? ' ▲' : ' ▼') : '';
  return `<th data-sort="${key}" class="sortable${on ? ' sorted' : ''}">${label}${arrow}</th>`;
}

const Panels = {
  fsAll: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',   // 全部A股含北交所

  // ===== 排行榜 =====
  rankFid: 'f3',
  rankFs: null,          // 市场范围，null = 全部A股
  sortKey: 'f3',         // 当前排序字段
  sortDir: -1,           // -1 降序，1 升序
  rankData: [],

  async loadRank() {
    const generation = this.rankRequest = (this.rankRequest || 0) + 1;
    const j = await API.list(this.rankFs || this.fsAll, this.sortKey, 1, 60, this.sortDir === 1 ? 0 : 1).catch(() => null);
    if (generation !== this.rankRequest) return;
    const tb = document.getElementById('rank-table');
    if (j?.code !== 0 || !j.list?.length) {
      tb.innerHTML = '<tr><td>排行榜暂不可用，请稍后重试</td></tr>';
      return;
    }
    this.rankData = j.list;
    this.renderRank();
  },

  renderRank() {
    const tb = document.getElementById('rank-table');
    const clientSort = this.sortKey === 'f12' || this.sortKey === 'f14';
    const list = clientSort ? sortRows(this.rankData, this.sortKey, this.sortDir) : this.rankData;
    const rows = list.map((s, i) =>
      `<tr data-secid="${(s.f12 && this.toSecid(s)) || ''}" data-code="${s.f12}" data-name="${s.f14}">
        <td class="num" style="color:var(--dim)">${i + 1}</td>
        <td>${s.f12}</td><td class="wl-name">${s.f14}</td>
        <td class="num ${cls(s.f2)}">${fmtNum(s.f2)}</td>
        <td class="num ${cls(s.f3)}">${fmtPct(s.f3)}</td>
        <td class="num">${fmtNum(s.f5, 0)}</td>
        <td class="num">${fmtAmount(s.f6)}</td>
        <td class="num">${fmtNum(s.f8)}%</td>
        <td class="num">${fmtNum(s.f10)}</td>
        <td class="num">${fmtAmount(s.f20)}</td>
      </tr>`).join('');
    tb.innerHTML = `<thead><tr><th style="color:var(--dim)">#</th>`
      + thHtml('f12', '代码', this.sortKey, this.sortDir)
      + thHtml('f14', '名称', this.sortKey, this.sortDir)
      + thHtml('f2', '现价', this.sortKey, this.sortDir)
      + thHtml('f3', '涨跌幅', this.sortKey, this.sortDir)
      + thHtml('f5', '成交量', this.sortKey, this.sortDir)
      + thHtml('f6', '成交额', this.sortKey, this.sortDir)
      + thHtml('f8', '换手', this.sortKey, this.sortDir)
      + thHtml('f10', '量比', this.sortKey, this.sortDir)
      + thHtml('f20', '总市值', this.sortKey, this.sortDir)
      + `</tr></thead><tbody>${rows}</tbody>`;
    tb.querySelectorAll('th[data-sort]').forEach(h => {
      h.addEventListener('click', () => this.sortRankBy(h.dataset.sort));
    });
    bindRowSelect(tb);
    // 保留键盘选中位置（自动刷新后不丢）
    const trs = tb.querySelectorAll('tbody tr[data-secid]');
    App.rankSel = Math.min(App.rankSel || 0, Math.max(0, trs.length - 1));
    if (trs[App.rankSel]) trs[App.rankSel].classList.add('kb-sel');
  },

  // 点表头排序：同列再点切方向；代码/名称本地排，其余让服务端按全市场排
  sortRankBy(key) {
    if (this.sortKey === key) {
      this.sortDir = -this.sortDir;
    } else {
      this.sortKey = key;
      this.sortDir = (key === 'f12' || key === 'f14') ? 1 : -1;
    }
    // 只有涨幅/成交额/换手/量比四个榜与标签对应，其他列排序时取消标签高亮
    document.querySelectorAll('#rank-sort button[data-fid]').forEach(b => b.classList.toggle('active', b.dataset.fid === key));
    if (key === 'f12' || key === 'f14') { this.renderRank(); return; }
    this.rankFid = key;
    this.loadRank();
  },

  // ===== 条件选股 =====
  async runScreener() {
    const numberOrNull = value => {
      if (value == null || String(value).trim() === '') return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };
    const conditions = [
      ['sc-price-min', 'f2'], ['sc-price-max', 'f2'],
      ['sc-pct-min', 'f3'], ['sc-pct-max', 'f3'],
      ['sc-turn-min', 'f8'], ['sc-turn-max', 'f8'],
      ['sc-vr-min', 'f10'],
      ['sc-cap-min', 'f20'], ['sc-cap-max', 'f20'],
    ].flatMap(([id, field]) => {
      const limit = numberOrNull(document.getElementById(id).value);
      if (limit == null) return [];
      return [{ field, maximum: id.endsWith('-max'), limit: field === 'f20' ? limit * 1e8 : limit }];
    });
    const table = document.getElementById('screener-table');
    const request = this.screenerRequest = (this.screenerRequest || 0) + 1;
    table.innerHTML = '<tr><td>正在选股，请稍候…</td></tr>';
    const candidates = new Map();
    let failedPages = 0;
    for (let page = 1; page <= 3; page++) {
      try {
        const response = await API.list(this.fsAll, 'f12', page, 200);
        if (response.code !== 0 || !Array.isArray(response.list)) {
          failedPages++;
        } else {
          for (const row of response.list) candidates.set(this.toSecid(row), row);
        }
      } catch {
        failedPages++;
      }
      if (request !== this.screenerRequest) return;
    }
    const coverage = `实际扫描 ${candidates.size} 只（代码排序取前 3 页${failedPages ? '，部分分页获取失败' : ''}）`;
    if (!candidates.size && failedPages) {
      table.innerHTML = '<tr><td>候选行情获取失败，请重试 · ' + coverage + '</td></tr>';
      return;
    }
    const hit = [...candidates.values()].filter(row => conditions.every(({ field, maximum, limit }) => {
      const value = numberOrNull(row[field]);
      return value != null && (maximum ? value <= limit : value >= limit);
    })).sort((a, b) => b.f3 - a.f3);
    if (!hit.length) {
      table.innerHTML = '<tr><td>没有符合条件的股票 · ' + coverage + '</td></tr>';
      return;
    }
    const rows = hit.slice(0, 100).map(s =>
      `<tr data-secid="${this.toSecid(s)}" data-code="${s.f12}" data-name="${s.f14}">
        <td>${s.f12}</td><td class="wl-name">${s.f14}</td>
        <td class="num ${cls(s.f2)}">${fmtNum(s.f2)}</td>
        <td class="num ${cls(s.f3)}">${fmtPct(s.f3)}</td>
        <td class="num">${fmtNum(s.f8)}%</td>
        <td class="num">${fmtNum(s.f10)}</td>
        <td class="num">${fmtAmount(s.f20)}</td>
      </tr>`).join('');
    table.innerHTML = `<thead><tr><th>代码</th><th>名称</th><th>现价</th><th>涨跌幅</th><th>换手</th><th>量比</th><th>总市值</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="7">${coverage} · 共选出 ${hit.length} 只（最多显示 100 只）</td></tr></tfoot>`;
    bindRowSelect(table);
  },

  toSecid(s) {
    // f13: 市场号 0=深圳 1=上海
    return (s.f13 === 1 ? '1.' : '0.') + s.f12;
  }
};
