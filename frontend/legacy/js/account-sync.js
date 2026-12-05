// Serialize authenticated writes and accept only the current session's responses.
class AccountSync {
  constructor(kind, field, apply) {
    this.kind = kind;
    this.field = field;
    this.apply = apply;
    this.session = null;
  }

  change(token, owner) {
    if ((this.session?.token || '') === token) return false;
    this.session = token ? { token, owner, revision: 0, ready: false, pending: null, saving: false, reading: false } : null;
    return true;
  }

  notify(text) {
    if (typeof UserMod !== 'undefined') UserMod.toast(text);
  }

  async post(endpoint, body) {
    const response = await fetch('/api/' + this.kind + '/' + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('请求失败');
    return response.json();
  }

  isCurrent(session) {
    return session === this.session && session?.token === UserMod.token();
  }

  accept(session, result) {
    session.revision = result.revision;
    session.ready = true;
    this.apply(result[this.field], result);
  }

  async refresh() {
    const session = this.session;
    if (!session || session.saving || session.reading) return;
    if (session.pending) return this.flush();
    session.reading = true;
    try {
      const result = await this.post('getstate', { token: session.token, versioned: true });
      if (!this.isCurrent(session) || session.pending || session.saving) return;
      if (result.code !== 0) throw new Error(result.msg);
      if (!session.ready || result.revision !== session.revision) {
        this.accept(session, result);
        if (result.notice) this.notify(result.notice);
      }
    } catch (error) {
      if (this.isCurrent(session) && !session.ready) this.notify(error.message || '存档暂不可用');
    } finally {
      session.reading = false;
    }
  }

  save(value) {
    if (!this.session?.ready || !this.isCurrent(this.session)) return false;
    this.session.pending = structuredClone(value);
    void this.flush();
    return true;
  }

  async flush() {
    const session = this.session;
    if (!this.isCurrent(session) || session.saving || !session.pending) return;
    const submitted = session.pending;
    session.saving = true;
    let wasSaved = false;
    try {
      const result = await this.post('state', {
        token: session.token, owner: session.owner, revision: session.revision, [this.field]: submitted,
      });
      if (!this.isCurrent(session)) return;
      if (result.code === 2 || result.reason === 'records') {
        session.pending = null;
        this.accept(session, result);
        this.notify(result.msg);
        return;
      }
      if (result.code !== 0) throw new Error(result.msg);
      session.revision = result.revision;
      if (Object.hasOwn(result, this.field)) this.apply(result[this.field], result);
      if (session.pending === submitted) session.pending = null;
      wasSaved = true;
    } catch (error) {
      if (this.isCurrent(session)) this.notify(error.message || '存档暂未同步');
    } finally {
      session.saving = false;
      if (wasSaved && this.isCurrent(session) && session.pending) void this.flush();
    }
  }

  async replace(endpoint, body, revision = this.session?.revision) {
    const session = this.session;
    if (!session?.ready || !this.isCurrent(session) || session.saving || session.pending) {
      this.notify('模拟盘存档正在同步，请稍后重试');
      return false;
    }
    session.saving = true;
    session.replacing = true;
    try {
      const result = await this.post(endpoint, { ...body, revision, token: session.token, owner: session.owner });
      if (!this.isCurrent(session)) return false;
      if (result.code === 2) this.accept(session, result);
      if (result.code !== 0) throw new Error(result.msg);
      this.accept(session, { ...result, [this.field]: result[this.field] ?? body[this.field] });
      return true;
    } catch (error) {
      if (this.isCurrent(session)) this.notify(error.message || '存档保存失败，请重试');
      return false;
    } finally {
      session.saving = false;
      session.replacing = false;
    }
  }
}
