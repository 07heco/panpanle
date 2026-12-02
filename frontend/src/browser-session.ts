import '../legacy/js/browser-session.js';

export function sessionToken(): string {
  const browser = globalThis as typeof globalThis & { PanpanleSession: { token(): string } };
  return browser.PanpanleSession.token();
}
