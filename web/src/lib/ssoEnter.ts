import { api } from './api.ts';
import type { LinkedApp } from './linkedApp.ts';

// Opened from the linked app: sign in here as the person signed in there, without a password.
//   /sso/enter#/note/<id>       → off to the app with a fresh PKCE challenge
//   /sso/enter#code=…&state=…   → back with a one-time code, traded for a session

export const ENTER_PATH = '/sso/enter';
const KEY = 'note_me.sso_enter';

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** Only places inside this app may be opened afterwards. */
const safeNext = (hash: string) => (/^#\/(note\/[\w-]+|settings)$/.test(hash) ? hash.slice(1) : '/');

/** Leaves for the linked app. Throws when there is none, or it cannot be asked. */
export async function startEnter(hash: string): Promise<void> {
  const { linked_app } = await api<{ linked_app: LinkedApp | null }>('GET', '/auth/config');
  if (!linked_app) throw new Error('no linked app');
  const verifier = random();
  const state = random();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(KEY, JSON.stringify({ verifier, state, next: safeNext(hash) }));
  const url = new URL('/api/v1/auth/sso/notes', linked_app.url);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', b64url(new Uint8Array(digest)));
  location.replace(url.toString());
}

/** Back from the app: signs in, or gives null when this browser did not ask or the app refused. */
export async function finishEnter<T>(params: URLSearchParams): Promise<{ result: T | null; next: string }> {
  let saved: { verifier?: string; state?: string; next?: string } = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
  } catch {
    // a damaged entry fails the state check
  }
  sessionStorage.removeItem(KEY);
  const next = safeNext('#' + (saved.next ?? ''));
  const code = params.get('code');
  if (!code || !saved.state || params.get('state') !== saved.state) return { result: null, next };
  return { result: await api<T>('POST', '/sso/enter', { code, code_verifier: saved.verifier }), next };
}
