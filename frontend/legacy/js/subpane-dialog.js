// ===== 主图 / 副图指标设置弹窗 =====
// 形态参考通达信「请选择副图指标」：红标题栏、左侧分类树、右侧指标列表、底部查找/确定/取消。
// 一个主图 + 1~3 个副图，点槽位切换编辑目标；每个窗格可单独选指标、设参数个数与参数值。
// 草稿（draft / draftParams）只在点「确定」时才写入 ChartMod，取消不改动图表。
const SubPaneDialog = {
  el: null, draft: null, draftParams: {}, slot: 0, group: 'common', query: '',
  recent: [], statusTimer: null,

  init() {
    this.el = document.getElementById('spd');
    if (!this.el) return;
    try { this.recent = JSON.parse(localStorage.getItem('tdx_ind_recent') || '[]'); } catch (e) { this.recent = []; }
    if (!Array.isArray(this.recent)) this.recent = [];
    const btn = document.getElementById('spd-open');
    if (btn) btn.addEventListener('click', () => this.open());
    document.getElementById('spd-x').addEventListener('click', () => this.close());
    document.getElementById('spd-cancel').addEventListener('click', () => this.close());
    document.getElementById('spd-ok').addEventListener('click', () => this.apply());
    document.getElementById('spd-reset').addEventListener('click', () => this.resetDraft());
    document.querySelector('#spd .spd-mask').addEventListener('click', () => this.close());

    document.getElementById('spd-count').addEventListener('click', e => {
      const b = e.target.closest('button[data-n]');
      if (b) { this.setCount(+b.dataset.n); }
    });
    document.getElementById('spd-slots').addEventListener('click', e => {
      const b = e.target.closest('button[data-slot]');
      if (b) { this.slot = +b.dataset.slot; this.group = 'all'; this.renderAll(); }
    });
    document.getElementById('spd-tree').addEventListener('click', e => {
      const b = e.target.closest('button[data-g]');
      if (b) { this.group = b.dataset.g; this.renderTree(); this.renderList(); }
    });
    document.getElementById('spd-list').addEventListener('click', e => {
      const it = e.target.closest('.spd-item');
      if (it) this.selectIndicator(it.dataset.name);
    });
    document.getElementById('spd-list').addEventListener('dblclick', e => {
      if (e.target.closest('.spd-item')) this.apply();
    });
    const search = document.getElementById('spd-search');
    search.addEventListener('input', e => { this.query = e.target.value.trim().toLowerCase(); this.renderList(); });
    search.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const first = document.querySelector('#spd-list .spd-item:not(.used)');
        if (first) this.selectIndicator(first.dataset.name);
      }
    });
    // 详情区：参数个数下拉 / 加减 / 参数值输入
    const detail = document.getElementById('spd-detail');
    detail.addEventListener('change', e => {
      const sel = e.target.closest('[data-pcount]');
      if (sel) { this.setParamCount(+sel.value); return; }
      const inp = e.target.closest('input[data-pi]');
      if (inp) this.setParamValue(+inp.dataset.pi, inp.value);
    });
    detail.addEventListener('click', e => {
      const b = e.target.closest('[data-pdelta]');
      if (b) {
        const n = this.currentName();
        this.setParamCount((this.draftParams[n] || []).length + (+b.dataset.pdelta));
      }
    });
    document.addEventListener('keydown', e => {
      if (this.el.classList.contains('hidden')) return;
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
      // 键盘精灵：弹窗打开时直接敲字母即开始查找（不抢输入框 / 下拉本身的输入）
      else if (/^[a-zA-Z]$/.test(e.key) && document.activeElement !== search &&
               document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT') {
        search.focus(); search.value = e.key; this.query = e.key.toLowerCase(); this.renderList();
      }
    });
  },

  // ===== 草稿 =====
  open() {
    const cfg = ChartMod.config || ChartMod.loadConfig();
    this.draft = { main: cfg.main, subs: cfg.subs.slice() };
    this.draftParams = {};
    const saved = ChartMod.indicatorParams || {};
    Object.keys(IND_TEMPLATES).forEach(n => {
      this.draftParams[n] = (Array.isArray(saved[n]) && saved[n].slice()) || IND_TEMPLATES[n].defaults.slice();
    });
    // 默认定位到「副图1」：完整分类树 + 常用指标列表，符合「选择副图指标」的使用场景
    this.slot = 1;
    this.group = 'common';
    this.query = '';
    document.getElementById('spd-search').value = '';
    this.el.classList.remove('hidden');
    this.renderAll();
    this.status(ChartMod.mode === 'trends'
      ? '当前是分时图，设置将在切回 K 线后显示' : '已定位副图1 · 选指标 / 设参数 → 确定', true);
    setTimeout(() => document.getElementById('spd-search').focus(), 30);
  },
  close() { if (this.el) this.el.classList.add('hidden'); },
  currentName() {
    return this.slot === 0 ? this.draft.main : this.draft.subs[this.slot - 1];
  },
  slotCount() { return 1 + this.draft.subs.length; },
  slotLabel(i) { return i === 0 ? '主图' : '副图' + i; },

  usedBy(name, exceptSlot) {
    const all = [this.draft.main].concat(this.draft.subs);
    return all.findIndex((n, i) => n === name && i !== exceptSlot);
  },
  setCount(n) {
    if (!Number.isInteger(n) || n < 1 || n > 3) return;
    const cur = this.draft.subs.slice(0, n);
    while (cur.length < n) {
      const used = [this.draft.main].concat(cur);
      const pick = ['VOL', 'MACD', 'KDJ'].find(x => !used.includes(x)) ||
        (IND_ITEMS.find(it => it.kind === 'sub' && !used.includes(it.name)) || {}).name;
      if (!pick) break;
      cur.push(pick);
      this.draftParams[pick] = this.draftParams[pick] || IND_TEMPLATES[pick].defaults.slice();
    }
    this.draft.subs = cur;
    if (this.slot >= this.slotCount()) this.slot = this.slotCount() - 1;
    this.renderAll();
    this.status('副图数量设为 ' + cur.length + ' 个', true);
  },
  resetDraft() {
    this.draft = IND_DEFAULT_CONFIG();
    this.group = 'common';
    this.query = '';
    document.getElementById('spd-search').value = '';
    this.slot = 1;
    this.renderAll();
    this.status('已恢复默认（主图 MA + 副图 VOL / MACD / KDJ），参数保持不变', true);
  },
  pushRecent(name) {
    this.recent = [name].concat(this.recent.filter(n => n !== name)).slice(0, 12);
    try { localStorage.setItem('tdx_ind_recent', JSON.stringify(this.recent)); } catch (e) {}
  },
  selectIndicator(name) {
    const used = this.usedBy(name, this.slot);
    if (used >= 0) {
      this.status(name + ' 已在「' + this.slotLabel(used) + '」使用，副图指标不能重复', false);
      return;
    }
    if (!IND_TEMPLATES[name]) return;
    if (this.slot === 0) this.draft.main = name;
    else this.draft.subs[this.slot - 1] = name;
    this.draftParams[name] = this.draftParams[name] || IND_TEMPLATES[name].defaults.slice();
    this.pushRecent(name);
    this.renderAll();
    this.status(this.slotLabel(this.slot) + ' → ' + name + ' · ' + IND_TEMPLATES[name].cn, true);
  },

  // ===== 参数草稿 =====
  setParamCount(n) {
    const name = this.currentName(), d = IND_TEMPLATES[name];
    if (!n || n < d.minCount || n > d.maxCount) {
      this.status(name + ' 参数个数限 ' + d.minCount + '~' + d.maxCount + ' 个', false);
      this.renderDetail(); return;
    }
    const cur = (this.draftParams[name] || []).slice();
    const next = [];
    for (let i = 0; i < n; i++) next.push(i < cur.length ? cur[i] : ChartMod.valueForIndex(name, i));
    this.draftParams[name] = next;
    this.renderDetail();
  },
  setParamValue(i, text) {
    const name = this.currentName();
    const v = ChartMod.parseIndicatorInput(text);
    if (!v || v.length !== 1) {
      this.status(name + '：每个参数填 1 个 1~' + IND_TEMPLATES[name].maxVal + ' 的整数', false);
      this.renderDetail(); return;
    }
    (this.draftParams[name] || [])[i] = v[0];
    this.status(name + ' 参数已改为 ' + this.draftParams[name].join(','), true);
  },

  // ===== 渲染 =====
  renderAll() {
    this.renderCount();
    this.renderSlots();
    this.renderTree();
    this.renderList();
    this.renderDetail();
  },
  renderCount() {
    document.querySelectorAll('#spd-count button[data-n]').forEach(b => {
      b.classList.toggle('active', +b.dataset.n === this.draft.subs.length);
    });
  },
  renderSlots() {
    const all = [this.draft.main].concat(this.draft.subs);
    document.getElementById('spd-slots').innerHTML =
      '<span class="spd-slots-label">当前窗格</span>' + all.map((n, i) =>
        '<button type="button" data-slot="' + i + '" class="' + (i === this.slot ? 'active' : '') + '">' +
        '<em>' + this.slotLabel(i) + '</em><b>' + n + '</b>' +
        '<span>' + (IND_TEMPLATES[n] ? IND_TEMPLATES[n].cn : '') + '</span></button>').join('');
  },
  kindItems() {
    const kind = this.slot === 0 ? 'main' : 'sub';
    return IND_ITEMS.filter(it => it.kind === kind);
  },
  groupItems(g) {
    const kind = this.slot === 0 ? 'main' : 'sub';
    let arr;
    if (g === 'all') arr = this.kindItems();
    else if (g === 'user') {
      const used = [this.draft.main].concat(this.draft.subs);
      const names = [];
      this.recent.concat(used).forEach(n => {
        if (IND_TEMPLATES[n] && IND_TEMPLATES[n].kind === kind && !names.includes(n)) names.push(n);
      });
      arr = names.map(n => IND_ITEMS.find(it => it.name === n)).filter(Boolean);
    } else arr = this.kindItems().filter(it => it.groups.includes(g));
    if (!this.query) return arr;
    return arr.filter(it => (it.name + ' ' + it.cn + ' ' + it.py).toLowerCase().includes(this.query));
  },
  renderTree() {
    const kind = this.slot === 0 ? 'main' : 'sub';
    const groups = IND_GROUPS.filter(g => {
      if (g.id === 'all' || g.id === 'user') return true;
      return IND_ITEMS.some(it => it.kind === kind && it.groups.includes(g.id));
    });
    const cur = groups.some(g => g.id === this.group) ? this.group : 'all';
    this.group = cur;
    document.getElementById('spd-tree').innerHTML = groups.map(g => {
      const n = this.groupItems(g.id).length;
      return '<button type="button" data-g="' + g.id + '" class="' + (g.id === cur ? 'active' : '') + '">' +
        '<i>' + (g.id === 'all' || g.id === 'user' ? '▣' : '⊕') + '</i>' + g.label +
        '<em>' + n + '</em></button>';
    }).join('');
  },
  renderList() {
    const items = this.groupItems(this.group);
    const cur = this.currentName();
    const g = IND_GROUPS.find(x => x.id === this.group);
    document.getElementById('spd-list-title').textContent = (g ? g.label : '全部') +
      ' · ' + (this.slot === 0 ? '主图指标' : '副图指标');
    document.getElementById('spd-list-count').textContent = '共 ' + items.length + ' 个';
    document.getElementById('spd-list').innerHTML = items.length ? items.map(it => {
      const used = this.usedBy(it.name, this.slot);
      const p = this.draftParams[it.name] || it.defaults;
      return '<div class="spd-item' + (it.name === cur ? ' selected' : '') +
        (used >= 0 ? ' used' : '') + '" data-name="' + it.name + '" title="' + it.desc + '">' +
        '<b>' + it.name + '</b><span>' + it.cn + '</span>' +
        '<em>' + (p.length ? p.join(',') : '无参数') + '</em>' +
        (used >= 0 ? '<i>已在' + this.slotLabel(used) + '</i>' : '') +
        '</div>';
    }).join('') : '<div class="spd-none">该分类暂无匹配的指标<br>可切换分类或清空查找条件</div>';
  },
  renderDetail() {
    const name = this.currentName(), d = IND_TEMPLATES[name];
    if (!d) return;
    const arr = this.draftParams[name] || [];
    const fixed = d.minCount === d.maxCount;
    const opts = Array.from({ length: d.maxCount - d.minCount + 1 }, (_, k) => {
      const c = d.minCount + k;
      return '<option value="' + c + '"' + (c === arr.length ? ' selected' : '') + '>' + c + '</option>';
    }).join('');
    const fields = arr.map((v, i) =>
      '<label><span>' + this.paramLabel(name, i) + '</span>' +
      '<input type="text" inputmode="numeric" data-pi="' + i + '" value="' + v + '" autocomplete="off"></label>').join('');
    document.getElementById('spd-detail').innerHTML =
      '<div class="spd-d-head"><b>' + name + '</b><span>' + d.cn + '</span></div>' +
      '<div class="spd-d-slot">' + this.slotLabel(this.slot) + ' · ' + d.badge + '指标</div>' +
      '<p class="spd-d-desc">' + d.desc + '</p>' +
      '<div class="spd-d-sec"><span>参数设置</span>' +
        (fixed ? '<em>' + arr.length + ' 个 · 固定</em>'
          : '<span class="spd-pcount"><select data-pcount>' + opts + '</select><em>个</em>' +
            '<button type="button" data-pdelta="-1" title="减少一个参数">−</button>' +
            '<button type="button" data-pdelta="1" title="增加一个参数">+</button></span>') +
      '</div>' +
      '<div class="spd-d-fields">' + (fields || '<span class="spd-none">该指标无需参数</span>') + '</div>' +
      '<div class="spd-d-tip">' + d.hint + '</div>' +
      '<div class="spd-d-tip">线条颜色在图表上方各窗格的参数行里点击色块设置</div>';
  },
  paramLabel(name, i) {
    const d = IND_TEMPLATES[name] || {}, gs = d.groupSize || 1;
    if (gs <= 1) {
      if (name === 'MA' || name === 'VOL') return 'MA' + (i + 1);
      return (d.names && d.names[i]) ? d.names[i] : 'P' + (i + 1);
    }
    const g = Math.floor(i / gs), k = i % gs;
    const pre = g ? (g + 1) + '·' : '';
    return pre + ((d.names && d.names[k]) ? d.names[k] : 'P' + (k + 1));
  },

  status(msg, ok) {
    const el = document.getElementById('spd-status');
    if (!el) return;
    el.textContent = msg;
    el.className = 'spd-status' + (ok ? ' ok' : ' bad');
    clearTimeout(this.statusTimer);
    if (msg) this.statusTimer = setTimeout(() => { el.textContent = ''; el.className = 'spd-status'; }, 4500);
  },

  // ===== 应用草稿 =====
  apply() {
    // 1) 先统一校验所有被编辑过的指标参数
    for (const n of Object.keys(this.draftParams)) {
      const v = ChartMod.validateIndicatorParams(n, this.draftParams[n]);
      if (!v.ok) { this.status(n + '：' + v.msg, false); return; }
    }
    // 2) 写入参数（此时还不 override，等窗格配置生效后按 paneId 精准下发）
    if (!ChartMod.indicatorParams) ChartMod.loadIndicatorParams();
    Object.keys(this.draftParams).forEach(n => {
      ChartMod.indicatorParams[n] = this.draftParams[n].slice();
    });
    ChartMod.saveIndicatorParams();
    // 3) 应用窗格配置：换指标 / 增删窗格 / 重建参数行
    const r = ChartMod.applySubPaneConfig(this.draft);
    if (!r.ok) { this.status(r.msg, false); return; }
    ChartMod.activeNames().forEach(n => {
      ChartMod.applyIndicatorParam(n, ChartMod.indicatorParams[n].slice());
    });
    ChartMod.applyIndicatorColors();
    try { if (typeof IndParams !== 'undefined') IndParams.render(); } catch (e) {}
    this.close();
    try { if (typeof IndParams !== 'undefined') IndParams.say(
      '主图 ' + this.draft.main + ' + 副图 ' + this.draft.subs.join(' / ') + ' 已生效', true); } catch (e) {}
  }
};

onTerminalReady(() => {
  try { SubPaneDialog.init(); } catch (e) { console.error('副图设置弹窗初始化失败', e); }
});
