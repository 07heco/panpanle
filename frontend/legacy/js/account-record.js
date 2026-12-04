const AccountRecord = {
  bound: false,
  esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  time(value) {
    if (!value) return '—';
    const d = new Date(Number(value));
    return Number.isNaN(d.getTime()) ? '—' : new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium'
    }).format(d);
  },
  bind() {
    if (this.bound) return;
    this.bound = true;
    document.getElementById('account-record-refresh')?.addEventListener('click', () => this.load());
    document.getElementById('account-record-remove')?.addEventListener('click', () => this.remove());
  },
  async load() {
    this.bind();
    const status = document.getElementById('account-record-status');
    const summary = document.getElementById('account-record-summary');
    const table = document.getElementById('account-record-events');
    if (!UserMod.isLogin()) { if (status) status.textContent = '请先登录'; return; }
    if (status) status.textContent = '正在读取…';
    try {
      const token = UserMod.token();
      const [account, events, security] = await Promise.all([
        UserMod.call('account', { token }), UserMod.call('events', { token, limit: 40 }), UserMod.call('events/summary', { token })
      ]);
      if (token !== UserMod.token()) return;
      if (account.code !== 0 || events.code !== 0) throw new Error(account.msg || events.msg || '读取失败');
      const a = account.account || {}, s = account.stats || {};
      summary.innerHTML = [
        ['账号', a.user], ['注册时间', this.time(a.created)], ['最后登录', this.time(a.lastLogin)],
        ['登录次数', s.logins || 0], ['失败次数', s.fails || 0], ['在线设备', a.sessions || 0]
      ].map(([key, value]) => `<div><dt>${this.esc(key)}</dt><dd>${this.esc(value)}</dd></div>`).join('');
      const labels = { register: '注册', login: '登录', logout: '退出', password: '改密', profile: '资料', post: '发帖', comment: '评论' };
      table.innerHTML = '<thead><tr><th>时间</th><th>事件</th><th>结果</th><th>来源</th></tr></thead><tbody>' +
        (events.list || []).slice().reverse().map(item => `<tr><td>${this.esc(this.time(item.ts))}</td><td>${this.esc(labels[item.event] || item.event)}</td><td>${item.ok === false ? '失败' : '成功'}</td><td>${this.esc(item.ip || item.ua || '—')}</td></tr>`).join('') +
        '</tbody>';
      if (status) status.textContent = security.suspicious ? `最近 24 小时失败登录 ${security.fails24h} 次` : (a.deletedAt ? '账号已注销，数据已保留' : `最近 ${events.list?.length || 0} 条事件`);
    } catch (error) {
      if (status) status.textContent = error.message || '账户档案读取失败';
    }
  },
  async remove() {
    if (!UserMod.isLogin()) return;
    const password = window.prompt('请输入当前密码以确认注销');
    if (!password) return;
    const status = document.getElementById('account-record-remove-status');
    const error = await UserMod.removeAccount(password);
    if (error) { if (status) status.textContent = error; return; }
    if (status) status.textContent = '账号已注销，正在退出…';
    UserMod.logout();
    UserMod.afterAuthChange();
    setUserPage('login');
  }
};
