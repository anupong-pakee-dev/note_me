import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

// Preferences cached on the device so they work before login and offline.

export const LOCALES = ['th', 'en', 'ja'] as const;
export type Locale = (typeof LOCALES)[number];
export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);

/** Before a language is chosen: Japanese on a Japanese browser, otherwise Thai. */
const firstLocale = (): Locale => (/^ja\b/i.test(navigator.language) ? 'ja' : 'th');

export interface Prefs {
  locale: Locale;
  captureShortcut: string;
}

const KEY = 'note_me.prefs';
const ACCOUNT_KEY = 'note_me.account';
localStorage.removeItem('note_me.signed_in'); // single-user version
export const DEFAULT_SHORTCUT = 'Alt+N';

export function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      locale: isLocale(p.locale) ? p.locale : firstLocale(),
      captureShortcut: typeof p.captureShortcut === 'string' && p.captureShortcut ? p.captureShortcut : DEFAULT_SHORTCUT,
    };
  } catch {
    return { locale: firstLocale(), captureShortcut: DEFAULT_SHORTCUT };
  }
}

export function savePrefs(patch: Partial<Prefs>): Prefs {
  const next = { ...loadPrefs(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new Event('note-me:prefs'));
  return next;
}

/** The account signed in on this device, kept so the app opens offline (FR-9.8). */
export interface Account {
  id: string;
  email: string;
  display_name: string;
}

export function getAccount(): Account | null {
  try {
    const a = JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? 'null');
    return a && typeof a.id === 'string' ? a : null;
  } catch {
    return null;
  }
}

export function setAccount(a: Account | null): void {
  if (a) localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ id: a.id, email: a.email, display_name: a.display_name }));
  else localStorage.removeItem(ACCOUNT_KEY);
  window.dispatchEvent(new Event('note-me:account'));
}

export function isSignedIn(): boolean {
  return getAccount() !== null;
}

/** "Alt+N" style string for a keyboard event, or null for a bare modifier. */
export function shortcutFromEvent(e: KeyboardEvent | ReactKeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  const code = e.code;
  const key = code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(key);
  return parts.join('+');
}

export function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean {
  return shortcutFromEvent(e)?.toLowerCase() === shortcut.toLowerCase();
}
