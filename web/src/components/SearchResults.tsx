import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { searchLocal, splitMatches, type SearchHit } from '../lib/search.ts';
import { onLocalChange } from '../lib/db.ts';
import { openNote } from '../lib/route.ts';

function Highlight({ text, query }: { text: string; query: string }) {
  return (
    <>
      {splitMatches(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

// Searches the local copy, so results are instant and work offline (FR-6).
export function SearchResults(props: { query: string; includeTrash: boolean; onIncludeTrash: (v: boolean) => void; onClear: () => void }) {
  const { query, includeTrash } = props;
  const { t } = useTranslation();
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = () => void searchLocal(query, includeTrash).then((r) => !cancelled && setHits(r));
    run();
    const off = onLocalChange(run);
    return () => {
      cancelled = true;
      off();
    };
  }, [query, includeTrash]);

  return (
    <section aria-label={t('search.label')}>
      <div className="board-head">
        <p className="muted" aria-live="polite">
          {hits ? (hits.length ? t('search.results', { count: hits.length }) : t('search.empty', { query: query.trim() })) : ''}
        </p>
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={includeTrash} onChange={(e) => props.onIncludeTrash(e.target.checked)} />
            {t('search.includeTrash')}
          </label>
          <button type="button" className="btn quiet" onClick={props.onClear}>
            {t('search.clear')}
          </button>
        </div>
      </div>
      <div className="grid">
        {hits?.map(({ note, snippet }) => (
          <article key={note.id} className={`card ${note.deleted_at ? 'trashed' : ''}`}>
            <button type="button" className="card-body as-button" onClick={() => openNote(note.id)}>
              {note.title && (
                <h3>
                  <Highlight text={note.title} query={query} />
                </h3>
              )}
              <p className="preview">
                <Highlight text={snippet} query={query} />
              </p>
              {note.deleted_at && <span className="tag">{t('search.inTrash')}</span>}
              {note.status === 'inbox' && !note.deleted_at && <span className="tag">{t('tabs.inbox')}</span>}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
