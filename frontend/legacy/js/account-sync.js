// Serialize authenticated writes and accept only the current session's responses.
class AccountSync {
  constructor(kind, field, apply) {
    this.kind = kind;
    this.field = field;
    this.apply = apply;
    this.session = null;
  }

  change(token) {
    if ((this.session?.token || '') === token) return false;
    this.session = token ? { token, revision: 0, ready: false, pending: null, saving: false, reading: false } : null;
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

  async refresh() {
    const session = this.session;
    if (!session || session.saving || session.reading) return;
    if (session.pending) return this.flush();
    session.reading = true;
    try {
      const result = await this.post('getstate', { token: session.token, versioned: true });
      if (session !== this.session || session.pending || session.saving) return;
      if (result.code !== 0) throw new Error(result.msg);
      if (!session.ready || result.revision !== session.revision) {
        session.revision = result.revision;
        session.ready = true;
        this.apply(result[this.field]);
        if (result.notice) this.notify(result.notice);
      }
    } catch (error) {
      if (session === this.session && !session.ready) this.notify(error.message || '存档暂不可用');
    } finally {
      session.reading = false;
    }
  }

  save(value) {
    if (!this.session?.ready) return false;
    this.session.pending = structuredClone(value);
    void this.flush();
    return true;
  }

  async flush() {
    const session = this.session;
    if (!session || session.saving || !session.pending) return;
    const submitted = session.pending;
    session.saving = true;
    let wasSaved = false;
    try {
      const result = await this.post('state', {
        token: session.token, revision: session.revision, [this.field]: submitted,
      });
      if (session !== this.session) return;
      if (result.code === 2) {
        session.pending = null;
        session.revision = result.revision;
        this.apply(result[this.field]);
        this.notify(result.msg);
        return;
      }
      if (result.code !== 0) throw new Error(result.msg);
      session.revision = result.revision;
      if (session.pending === submitted) session.pending = null;
      wasSaved = true;
    } catch (error) {
      if (session === this.session) this.notify(error.message || '存档暂未同步');
    } finally {
      session.saving = false;
      if (wasSaved && session === this.session && session.pending) void this.flush();
    }
  }
}
