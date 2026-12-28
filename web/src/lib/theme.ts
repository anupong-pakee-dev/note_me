import { useEffect, useState } from 'react';

/** What the user picked. 'auto' follows the clock: light 06:00–17:59, dark otherwise. */
export type ThemePref = 'light' | 'dark' | 'auto';
export type Theme = 'light' | 'dark';
export const THEME_PREFS: ThemePref[] = ['light', 'dark', 'auto'];

const STORAGE_KEY = 'note_me.theme';
const LIGHT_FROM = 6;
const DARK_FROM = 18;
const META_COLORS: Record<Theme, string> = { light: '#fff7fa', dark: '#1a1016' };

export function resolveTheme(pref: ThemePref, hour: number): Theme {
  if (pref !== 'auto') return pref;
  return hour >= LIGHT_FROM && hour < DARK_FROM ? 'light' : 'dark';
}

export function loadThemePref(): ThemePref {
  if (typeof localStorage === 'undefined') return 'auto';
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved === 'light' || saved === 'dark' || saved === 'auto' ? saved : 'auto';
}

let current: ThemePref = loadThemePref();
const listeners = new Set<(p: ThemePref) => void>();

function paint() {
  const theme = resolveTheme(current, new Date().getHours());
  const root = document.documentElement;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META_COLORS[theme]);
}

/** Paints the saved theme now and keeps 'auto' in step with the clock. */
export function startTheme() {
  paint();
  // Once a minute is enough to catch 06:00 and 18:00; also re-check when the tab comes back.
  window.setInterval(paint, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') paint();
  });
}

export function setThemePref(p: ThemePref) {
  current = p;
  localStorage.setItem(STORAGE_KEY, p);
  paint();
  listeners.forEach((l) => l(p));
}

export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState(current);
  useEffect(() => {
    listeners.add(setPref);
    return () => {
      listeners.delete(setPref);
    };
  }, []);
  return [pref, setThemePref];
}
