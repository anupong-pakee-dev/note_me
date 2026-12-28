import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CaptureBox } from './CaptureBox.tsx';
import { Icon } from './Icon.tsx';
import { Layout } from './Layout.tsx';
import { NoteBoard, type Tab } from './NoteBoard.tsx';
import { SakuraTree } from './SakuraTree.tsx';
import { SearchResults } from './SearchResults.tsx';
import { createBlankNote } from '../lib/repo.ts';
import { loadChunk } from '../lib/loadChunk.ts';
import { FOCUS_CAPTURE, openNote } from '../lib/route.ts';

// The editor (with the to-do list and budget section) is its own file, fetched right
// after the board shows so the first note still opens at once.
const loadEditor = () => import('./NoteEditor.tsx');
const NoteEditor = lazy(() => loadChunk(loadEditor).then((m) => ({ default: m.NoteEditor })));

const TITLES: Record<Tab, string> = { inbox: 'tabs.inbox', active: 'tabs.all', trash: 'tabs.trash' };

export function MainPage({ noteId }: { noteId: string | null }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem('note_me.tab') as Tab) || 'active');
  const [query, setQuery] = useState('');
  const [includeTrash, setIncludeTrash] = useState(false);

  useEffect(() => {
    const idle = window.setTimeout(() => void loadEditor().catch(() => {}), 300);
    return () => window.clearTimeout(idle);
  }, []);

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
    <>
      <Layout
        page={tab}
        onTab={(next) => {
          setQuery('');
          setTab(next);
          window.scrollTo({ top: 0 });
        }}
      >
        <div className="home">
          <div className="home-main">
            <CaptureBox autoFocus={!noteId} />
            <div className="page-head">
              <h1>{query.trim() ? t('search.label') : t(TITLES[tab])}</h1>
              <div className="search">
                <Icon name="search" size={18} />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                  placeholder={t('search.placeholder')}
                  aria-label={t('search.label')}
                />
              </div>
              {tab !== 'trash' && (
                <button type="button" className="btn primary new-note" onClick={async () => openNote(await createBlankNote())}>
                  <Icon name="plus" size={18} />
                  {t('note.new')}
                </button>
              )}
            </div>
            {query.trim() ? (
              <SearchResults query={query} includeTrash={includeTrash} onIncludeTrash={setIncludeTrash} onClear={() => setQuery('')} />
            ) : (
              <NoteBoard tab={tab} />
            )}
          </div>
          <aside className="home-side">
            <SakuraTree />
          </aside>
        </div>
      </Layout>

      {noteId && (
        <Suspense fallback={null}>
          <NoteEditor key={noteId} id={noteId} />
        </Suspense>
      )}
    </>
  );
}
