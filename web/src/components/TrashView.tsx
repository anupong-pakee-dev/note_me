import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { db } from '../lib/db.ts';
import { emptyTrash, purgeNote, restoreNote } from '../lib/repo.ts';
import { openNote } from '../lib/route.ts';
import { daysLeft } from '../lib/dates.ts';
import { showToast } from '../lib/toast.ts';
import { TRASH_DAYS } from '../../../shared/model.ts';
import { previewText } from '../../../shared/convert.ts';

export function TrashView() {
  const { t } = useTranslation();
  const notes = useLiveQuery(async () =>
    (await db.notes.toArray()).filter((n) => n.deleted_at).sort((a, b) => (a.deleted_at! < b.deleted_at! ? 1 : -1)),
  );

  if (!notes) return null;
  if (!notes.length) return <p className="empty">{t('empty.trash')}</p>;

  return (
    <>
      <div className="trash-head">
        <button
          type="button"
          className="btn danger-text"
          onClick={() => {
            if (confirm(t('trash.confirmEmpty', { count: notes.length }))) void emptyTrash();
          }}
        >
          {t('trash.emptyAll')}
        </button>
      </div>
      <div className="grid">
        {notes.map((n) => {
          const left = daysLeft(n.deleted_at!, TRASH_DAYS);
          return (
            <article key={n.id} className="card trashed">
              <button type="button" className="card-body as-button" onClick={() => openNote(n.id)}>
                {n.title && <h3>{n.title}</h3>}
                <p className="preview">{previewText(n.body, 200) || (n.kind === 'todo' ? '☑ to-do' : t('note.empty'))}</p>
              </button>
              <p className="small warn">{left > 0 ? t('trash.daysLeft', { count: left }) : t('trash.today')}</p>
              <footer className="card-foot">
                <button
                  type="button"
                  className="chip"
                  onClick={() => {
                    void restoreNote(n.id);
                    showToast(t('trash.restored'), { kind: 'success' });
                  }}
                >
                  {t('trash.restore')}
                </button>
                <button
                  type="button"
                  className="chip danger-text"
                  onClick={() => {
                    if (confirm(t('trash.confirmDelete'))) void purgeNote(n.id);
                  }}
                >
                  {t('trash.deleteForever')}
                </button>
              </footer>
            </article>
          );
        })}
      </div>
    </>
  );
}
