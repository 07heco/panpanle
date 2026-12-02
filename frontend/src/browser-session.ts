// The shared terminal loads browser-session.js before mounting account panels.
export function sessionToken(): string {
  const browser = globalThis as typeof globalThis & { PanpanleSession: { token(): string } };
  return browser.PanpanleSession.token();
}
