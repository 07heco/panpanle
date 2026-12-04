// The server token keeps its own validity. This controls how this browser retains it.
globalThis.PanpanleSession = {
  key: 'tdx_token',
  preference: 'tdx_keepalive',
  expiry: 'tdx_session_exp',

  mode() {
    return localStorage.getItem(this.preference) || '24h';
  },

  token() {
    const temporary = sessionStorage.getItem(this.key);
    if (temporary) return temporary;
    const expires = Number(localStorage.getItem(this.expiry));
    return expires && Date.now() >= expires ? '' : localStorage.getItem(this.key) || '';
  },

  store(token, mode = this.mode()) {
    localStorage.setItem(this.preference, mode);
    if (mode === 'off') {
      sessionStorage.setItem(this.key, token);
      localStorage.removeItem(this.key);
      localStorage.removeItem(this.expiry);
    } else {
      sessionStorage.removeItem(this.key);
      localStorage.setItem(this.expiry, String(Date.now() + (mode === '3h' ? 3 : 24) * 3600000));
      localStorage.setItem(this.key, token);
    }
  },

  clear(token) {
    if (sessionStorage.getItem(this.key) === token) sessionStorage.removeItem(this.key);
    if (localStorage.getItem(this.key) === token) {
      localStorage.removeItem(this.key);
      localStorage.removeItem(this.expiry);
    }
  },
};
