import { useSyncExternalStore } from 'react';

// Hash routes: #/ · #/note/<id> · #/settings — the back button closes the editor.
// Any other #/… address is "not found"; a hash that isn't a path (e.g. #token=…) is the board.

/** Event that moves the cursor into the quick-capture box. */
export const FOCUS_CAPTURE = 'note-me:focus-capture';

export type Route = { name: 'main'; noteId: string | null } | { name: 'settings'; noteId: null } | { name: 'notfound'; noteId: null; path: string };

function parse(hash: string): Route {
  const path = hash.replace(/^#/, '') || '/';
  const m = /^\/note\/([\w-]+)$/.exec(path);
  if (m) return { name: 'main', noteId: m[1]! };
  if (path === '/settings') return { name: 'settings', noteId: null };
  if (path === '/' || !path.startsWith('/')) return { name: 'main', noteId: null };
  return { name: 'notfound', noteId: null, path };
}

let current = parse(location.hash);
const subs = new Set<() => void>();
window.addEventListener('hashchange', () => {
  current = parse(location.hash);
  subs.forEach((fn) => fn());
});

export function useRoute(): Route {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => current,
  );
}

export function navigate(path: string): void {
  if (location.hash.replace(/^#/, '') !== path) location.hash = path;
}

/** Leaves the note editor: go back when we came from the list, so history stays clean. */
export function closeNote(): void {
  if (history.state?.fromList) history.back();
  else navigate('/');
}

export function openNote(id: string): void {
  history.pushState({ fromList: true }, '', `#/note/${id}`);
  current = parse(location.hash);
  subs.forEach((fn) => fn());
}

// Paths outside the signed-in app (sign-up, links from e-mails, privacy).
// They use the real path, since mailed links look like /verify-email#token=…

const pathSubs = new Set<() => void>();
let currentPath = location.pathname;
window.addEventListener('popstate', () => {
  currentPath = location.pathname;
  pathSubs.forEach((fn) => fn());
});

export function usePath(): string {
  return useSyncExternalStore(
    (fn) => {
      pathSubs.add(fn);
      return () => pathSubs.delete(fn);
    },
    () => currentPath,
  );
}

/** Moves to another public path (keeps history so Back works). */
export function goPath(path: string, replace = false): void {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  currentPath = location.pathname;
  pathSubs.forEach((fn) => fn());
}
