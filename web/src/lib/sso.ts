// A sign-in request from another app (single sign-on), kept while the person
// signs in or confirms their e-mail — possibly in another tab, so localStorage.

export const SSO_PATH = '/sso/authorize';
const KEY = 'note_me.sso_request';
const MAX_AGE_MS = 15 * 60_000;

/** Remembers the request when the page was opened at /sso/authorize?…. */
export function captureSsoRequest(): void {
  if (location.pathname === SSO_PATH && location.search) {
    localStorage.setItem(KEY, JSON.stringify({ search: location.search, at: Date.now() }));
  }
}

/** The pending request's query string, or null when there is none (or it is too old). */
export function ssoRequest(): string | null {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { search?: string; at?: number } | null;
    if (r?.search && typeof r.at === 'number' && Date.now() - r.at < MAX_AGE_MS) return r.search;
  } catch {
    // ignore a damaged entry
  }
  localStorage.removeItem(KEY);
  return null;
}

export function clearSsoRequest(): void {
  localStorage.removeItem(KEY);
}
