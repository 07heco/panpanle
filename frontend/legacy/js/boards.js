// 板块（自选股分组）UI：板块切换条、右键菜单、标记弹窗、右键长按拖动排序
const WlBoards = (function () {
  const TAG_PRESETS = [
    { t: '关注', c: '#facc15' }, { t: '风险', c: '#ef4444' }, { t: '已买', c: '#22c55e' },
    { t: '观察', c: '#38bdf8' }, { t: '预警', c: '#a855f7' }, { t: '核心', c: '#fb923c' }
  ];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

  let ctxSecid = '', ctxName = '';

  // 关闭所有浮层
  function closeAll() {
    ['wl-menu', 'board-menu', 'board-dialog', 'tag-dialog'].forEach(id => {
      const el = document.getElementById(id); if (el) el.classList.add('hidden');
    });
  }

  // ===== 板块切换条 =====
  function renderChips() {
    const bar = document.getElementById('board-chips');
    if (!bar) return;
    const boards = App.ensureBoards();
    const cur = App.getCurBoard();
    bar.innerHTML = boards.map(b =>
      `<button type="button" class="board-chip${b.id === cur ? ' active' : ''}" data-id="${b.id}" title="${esc(b.name)}（${b.stocks.length} 只）">${esc(b.name)}</button>`
    ).join('');
    bar.querySelectorAll('.board-chip').forEach(ch => {
      ch.addEventListener('click', () => App.switchBoard(ch.dataset.id));
      ch.addEventListener('contextmenu', e => {
        e.preventDefault(); e.stopPropagation();
        if (['recent', 'positions'].includes(boards.find(b => b.id === ch.dataset.id)?.kind)) return;
        openBoardMenu(ch.dataset.id, e.clientX, e.clientY);
      });
    });
  }

  // ===== 板块右键：重命名 / 删除 =====
  function openBoardMenu(id, x, y) {
    const m = document.getElementById('board-menu');
    m.dataset.id = id;
    m.style.left = Math.min(x, innerWidth - 160) + 'px';
    m.style.top = Math.min(y, innerHeight - 90) + 'px';
    m.classList.remove('hidden');
  }
  function bindBoardMenu() {
    const m = document.getElementById('board-menu');
    m.querySelectorAll('.ctx-item').forEach(it => {
      it.addEventListener('click', () => {
        const id = m.dataset.id;
        if (it.dataset.act === 'rename') openBoardDialog('rename', id);
        else if (it.dataset.act === 'delete') {
          const b = (App.ensureBoards().find(x => x.id === id)) || {};
          if (App.ensureBoards().length <= 1) { alert('至少保留一个板块'); }
          else if (confirm(`确定删除板块「${b.name || ''}」？板块内的个股记录将一并移除。`)) App.deleteBoard(id);
          closeAll();
        }
      });
    });
  }

  // ===== 新建 / 重命名 弹窗 =====
  function openBoardDialog(mode, id) {
    const dlg = document.getElementById('board-dialog');
    const input = document.getElementById('board-dialog-input');
    const title = document.getElementById('board-dialog-title');
    dlg.dataset.mode = mode; dlg.dataset.id = id || '';
    title.textContent = mode === 'rename' ? '重命名板块' : '新建板块';
    const b = mode === 'rename' ? (App.ensureBoards().find(x => x.id === id) || {}) : {};
    input.value = b.name || '';
    dlg.classList.remove('hidden');
    setTimeout(() => input.focus(), 30);
  }
  function bindBoardDialog() {
    const dlg = document.getElementById('board-dialog');
    const input = document.getElementById('board-dialog-input');
    const ok = document.getElementById('board-dialog-ok');
    const cancel = document.getElementById('board-dialog-cancel');
    const submit = () => {
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      if (dlg.dataset.mode === 'rename') App.renameBoard(dlg.dataset.id, name);
      else App.createBoard(name);
      closeAll();
    };
    ok.addEventListener('click', submit);
    cancel.addEventListener('click', closeAll);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') closeAll();
    });
  }

  // ===== 个股右键菜单 =====
  function openStockMenu(secid, name, x, y) {
    ctxSecid = secid; ctxName = name || '';
    const m = document.getElementById('wl-menu');
    m.style.left = Math.min(x, innerWidth - 200) + 'px';
    m.style.top = Math.min(y, innerHeight - 220) + 'px';
    m.classList.remove('hidden');
    buildFlyouts();
  }

  function buildFlyouts() {
    const boards = App.ensureBoards().filter(b => b.id !== App.getCurBoard());
    const boardList = boards.length
      ? boards.map(b => `<div class="ctx-sub" data-bid="${b.id}">${esc(b.name)} <span class="ctx-sub-n">${b.stocks.length}</span></div>`).join('')
      : `<div class="ctx-sub ctx-sub-empty">无其他板块</div>`;
    document.querySelector('#wl-menu [data-fly="copy"]').innerHTML = boardList;
    document.querySelector('#wl-menu [data-fly="move"]').innerHTML = boardList;
    const tagHtml = TAG_PRESETS.map((p, i) =>
      `<div class="ctx-sub ctx-tag" data-ti="${i}" style="--tc:${p.c}">${esc(p.t)}</div>`
    ).join('') + `<div class="ctx-sub ctx-tag-custom" data-act="tag-custom">自定义…</div>`;
    document.querySelector('#wl-menu [data-fly="tag"]').innerHTML = tagHtml;

    // 绑定复制/移动/标记 子项
    document.querySelectorAll('#wl-menu [data-fly="copy"] .ctx-sub[data-bid]').forEach(el => {
      el.onclick = () => { App.copyToBoard(ctxSecid, ctxName, el.dataset.bid, false); closeAll(); };
    });
    document.querySelectorAll('#wl-menu [data-fly="move"] .ctx-sub[data-bid]').forEach(el => {
      el.onclick = () => { App.copyToBoard(ctxSecid, ctxName, el.dataset.bid, true); closeAll(); };
    });
    document.querySelectorAll('#wl-menu [data-fly="tag"] .ctx-tag').forEach(el => {
      el.onclick = () => {
        const p = TAG_PRESETS[+el.dataset.ti];
        App.setStockTag(ctxSecid, p.t, p.c); closeAll();
      };
    });
    const customTag = document.querySelector('#wl-menu [data-fly="tag"] .ctx-tag-custom');
    if (customTag) customTag.onclick = () => { openTagDialog(ctxSecid, ctxName); };
  }

  function bindStockMenu() {
    const m = document.getElementById('wl-menu');
    m.querySelector('[data-act="del"]').addEventListener('click', () => {
      App.removeFromBoard(ctxSecid); closeAll();
    });
    // 点击空白处关闭（菜单/弹窗）
    document.addEventListener('mousedown', e => {
      if (!e.target.closest('#wl-menu') && !e.target.closest('#board-menu') &&
          !e.target.closest('#board-dialog') && !e.target.closest('#tag-dialog') &&
          !e.target.closest('.board-chip')) {
        closeAll();
      }
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });
  }

  // ===== 标记自定义弹窗 =====
  function openTagDialog(secid, name) {
    const dlg = document.getElementById('tag-dialog');
    const input = document.getElementById('tag-dialog-input');
    dlg.dataset.secid = secid;
    input.value = '';
    // 当前标记颜色（若有）
    const b = App.curBoard();
    const st = (b.stocks.find(x => x.s === secid)) || {};
    let curColor = st.c || TAG_PRESETS[0].c;
    renderSwatches(dlg, curColor);
    dlg.classList.remove('hidden');
    setTimeout(() => input.focus(), 30);
  }
  function renderSwatches(dlg, curColor) {
    const wrap = dlg.querySelector('.tag-swatches');
    wrap.innerHTML = TAG_PRESETS.map(p =>
      `<button type="button" class="tag-sw${p.c === curColor ? ' active' : ''}" style="background:${p.c}" data-c="${p.c}" title="${esc(p.t)}"></button>`
    ).join('');
    let chosen = curColor;
    wrap.querySelectorAll('.tag-sw').forEach(btn => {
      btn.onclick = () => {
        chosen = btn.dataset.c;
        wrap.querySelectorAll('.tag-sw').forEach(x => x.classList.toggle('active', x === btn));
      };
    });
    dlg._chosen = () => chosen;
  }
  function bindTagDialog() {
    const dlg = document.getElementById('tag-dialog');
    const input = document.getElementById('tag-dialog-input');
    const ok = document.getElementById('tag-dialog-ok');
    const cancel = document.getElementById('tag-dialog-cancel');
    const clear = document.getElementById('tag-dialog-clear');
    const submit = () => {
      const txt = input.value.trim();
      const color = dlg._chosen ? dlg._chosen() : TAG_PRESETS[0].c;
      App.setStockTag(dlg.dataset.secid, txt, txt ? color : '');
      closeAll();
    };
    ok.addEventListener('click', submit);
    cancel.addEventListener('click', closeAll);
    clear.addEventListener('click', () => { App.setStockTag(dlg.dataset.secid, '', ''); closeAll(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') closeAll();
    });
  }

  // ===== 右键长按拖动排序 =====
  function bindDrag() {
    const wrap = document.getElementById('watchlist-wrap');
    if (!wrap) return;
    const rb = { down: false, dragging: false, justDragged: false, row: null, x: 0, y: 0, secid: '' };

    wrap.addEventListener('mousedown', e => {
      if (e.button !== 2) return;           // 仅右键
      const tr = e.target.closest('tr[data-secid]');
      if (!tr) return;
      rb.down = true; rb.dragging = false; rb.justDragged = false;
      rb.row = tr; rb.x = e.clientX; rb.y = e.clientY; rb.secid = tr.dataset.secid;
    });

    window.addEventListener('mousemove', e => {
      if (!rb.down) return;
      if (!rb.dragging) {
        if (Math.hypot(e.clientX - rb.x, e.clientY - rb.y) > 6) {
          rb.dragging = true;
          document.body.classList.add('wl-dragging');
          if (rb.row) rb.row.classList.add('wl-drag-row');
        }
      }
      if (rb.dragging) {
        e.preventDefault();
        // 用行矩形命中，避免 elementFromPoint 命中 sticky 表头 / 覆盖层
        const body = rb.row.closest('tbody') || rb.row.parentNode;
        if (!body) return;
        const rows = Array.from(body.querySelectorAll('tr[data-secid]'));
        let target = null;
        for (const r of rows) {
          const rr = r.getBoundingClientRect();
          if (e.clientY >= rr.top && e.clientY <= rr.bottom) { target = r; break; }
        }
        if (!target && rows.length) {
          const first = rows[0].getBoundingClientRect();
          const last = rows[rows.length - 1].getBoundingClientRect();
          target = e.clientY < first.top ? rows[0] : rows[rows.length - 1];
        }
        if (target && target !== rb.row) {
          const rr = target.getBoundingClientRect();
          if (e.clientY < rr.top + rr.height / 2) target.parentNode.insertBefore(rb.row, target);
          else target.parentNode.insertBefore(rb.row, target.nextSibling);
        }
      }
    });

    window.addEventListener('mouseup', e => {
      if (e.button !== 2) return;
      if (rb.down && rb.dragging) {
        rb.dragging = false; rb.down = false; rb.justDragged = true;
        document.body.classList.remove('wl-dragging');
        if (rb.row) rb.row.classList.remove('wl-drag-row');
        const secids = Array.from(rb.row.parentNode.querySelectorAll('tr[data-secid]')).map(x => x.dataset.secid);
        App.reorderCurrentBoard(secids);
      }
      rb.down = false; rb.dragging = false; rb.row = null;
    });

    // 右键菜单：阻止原生菜单；刚拖动结束则不弹菜单
    wrap.addEventListener('contextmenu', e => {
      e.preventDefault();
      const tr = e.target.closest('tr[data-secid]');
      if (!tr) return;
      if (rb.justDragged) { rb.justDragged = false; return; }
      const nameCell = tr.querySelector('.wl-name');
      const name = tr.dataset.name || (nameCell && nameCell.textContent.replace('×', '').trim()) || '';
      openStockMenu(tr.dataset.secid, name, e.clientX, e.clientY);
    });
  }

  function init() {
    renderChips();
    bindBoardMenu();
    bindBoardDialog();
    bindStockMenu();
    bindTagDialog();
    bindDrag();
    const addBtn = document.getElementById('board-add');
    if (addBtn) addBtn.addEventListener('click', () => openBoardDialog('new'));
  }

  return { init, renderChips, openStockMenu, openBoardMenu };
})();
