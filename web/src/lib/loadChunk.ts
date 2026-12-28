// Pages that load on demand have a new file name in every release. A tab that was open during
// a release asks for a file that is gone, so the page is loaded again once, which brings the
// new release. When that does not help either, the error goes to the CrashScreen.

const KEY = 'note_me.reloaded_at';
const ONCE_PER_MS = 30_000;
const RETRY_MS = 500;

export async function loadChunk<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    await new Promise((r) => setTimeout(r, RETRY_MS)); // a short network drop
  }
  try {
    return await load();
  } catch (err) {
    if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) < ONCE_PER_MS) throw err;
    sessionStorage.setItem(KEY, String(Date.now()));
    location.reload();
    return new Promise(() => {}); // the page is on its way out
  }
}
