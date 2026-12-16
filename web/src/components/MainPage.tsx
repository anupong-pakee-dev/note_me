import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CaptureBox } from './CaptureBox.tsx';
import { SyncIndicator } from './SyncIndicator.tsx';
import { NoteBoard, type Tab } from './NoteBoard.tsx';
import { SearchResults } from './SearchResults.tsx';
import { FOCUS_CAPTURE } from '../lib/route.ts';
import { getAccount } from '../lib/prefs.ts';
import { useLinkedApp } from '../lib/linkedApp.ts';

// The editor (with the to-do list and budget section) is its own file, fetched right
// after the board shows so the first note still opens at once.
const loadEditor = () => import('./NoteEditor.tsx');
const NoteEditor = lazy(() => loadEditor().then((m) => ({ default: m.NoteEditor })));

/** Switch to the app that shares this account (single sign-on): no second sign-in. */
function AppSwitch() {
  const { t } = useTranslation();
  const app = useLinkedApp();
  if (!app) return null;
  return (
    <a className="app-switch" href={app.url} title={t('appSwitch.title', { name: app.name })} aria-label={t('appSwitch.title', { name: app.name })}>
      <span className="app-switch-mark" aria-hidden="true">฿</span>
      <span className="app-switch-name">{app.name}</span>
    </a>
  );
}

/** Which account is in use: matters on a shared device (section 7). */
function AccountChip() {
  const { t } = useTranslation();
  const [account, setAccountState] = useState(getAccount);
  useEffect(() => {
    const idle = window.setTimeout(() => void loadEditor(), 300);
    return () => window.clearTimeout(idle);
  }, []);

  useEffect(() => {
    const update = () => setAccountState(getAccount());
    window.addEventListener('note-me:account', update);
    return () => window.removeEventListener('note-me:account', update);
  }, []);
  if (!account) return null;
  const name = account.display_name || account.email;
  return (
    <a className="account-chip" href="#/settings" title={t('account.signedInAs', { name: account.email })}>
      {name}
    </a>
  );
}

export function MainPage({ noteId }: { noteId: string | null }) {
  const { t } = useTranslation();
  const [tab, setTabState] = useState<Tab>(() => (sessionStorage.getItem('note_me.tab') as Tab) || 'active');
  const [query, setQuery] = useState('');
  const [includeTrash, setIncludeTrash] = useState(false);

  const setTab = (next: Tab) => {
    sessionStorage.setItem('note_me.tab', next);
    setTabState(next);
  };

  // PWA shortcut "จดด่วน" opens /?capture=1 (FR-4.5).
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has('capture')) {
      url.searchParams.delete('capture');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
      window.dispatchEvent(new Event(FOCUS_CAPTURE));
    }
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <CaptureBox autoFocus={!noteId} />
          <div className="toolbar">
            <span className="brand" aria-hidden="true">
              <img src="/icons/icon.svg" alt="" width={22} height={22} />
            </span>
            <div className="search">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                placeholder={t('search.placeholder')}
                aria-label={t('search.label')}
              />
            </div>
            <SyncIndicator />
            <AccountChip />
            <AppSwitch />
            <a className="icon-btn" href="#/settings" aria-label={t('settings.open')} title={t('settings.open')}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.6 7.6 0 0 0 1.7-1l2.4 1 2-3.4-2-1.6ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"
                  transform="translate(-1 0)"
                />
              </svg>
            </a>
          </div>
        </div>
      </header>

      <main className="content">
        {query.trim() ? (
          <SearchResults query={query} includeTrash={includeTrash} onIncludeTrash={setIncludeTrash} onClear={() => setQuery('')} />
        ) : (
          <NoteBoard tab={tab} onTab={setTab} />
        )}
      </main>

      <button
        type="button"
        className="fab"
        aria-label={t('fab')}
        onClick={() => {
          window.scrollTo({ top: 0 });
          window.dispatchEvent(new Event(FOCUS_CAPTURE));
        }}
      >
        <span aria-hidden="true">+</span>
      </button>

      {noteId && (
        <Suspense fallback={null}>
          <NoteEditor key={noteId} id={noteId} />
        </Suspense>
      )}
    </div>
  );
}
