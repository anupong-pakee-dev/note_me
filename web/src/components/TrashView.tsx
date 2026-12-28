import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { db } from '../lib/db.ts';
import { emptyTrash, purgeNote, restoreNote } from '../lib/repo.ts';
import { openNote } from '../lib/route.ts';
import { daysLeft } from '../lib/dates.ts';
import { showToast } from '../lib/toast.ts';
import { TRASH_DAYS } from '../../../shared/model.ts';
import { Confirm } from './Confirm.tsx';
import { Icon } from './Icon.tsx';
import { previewText } from '../../../shared/convert.ts';

export function TrashView() {
  const { t } = useTranslation();
  const notes = useLiveQuery(async () =>
    (await db.notes.toArray()).filter((n) => n.deleted_at).sort((a, b) => (a.deleted_at! < b.deleted_at! ? 1 : -1)),
  );

  const [asking, setAsking] = useState<string | null>(null); // a note id, or 'all'

  if (!notes) return null;
  if (!notes.length) return <p className="empty">{t('empty.trash')}</p>;

  return (
    <>
      <div className="trash-head">
        <button
          type="button"
          className="btn danger-text"
          onClick={() => {
            setAsking('all');
          }}
        >
          <Icon name="trash" size={18} />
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
                <p className="preview">{previewText(n.body, 200) || (n.kind === 'todo' ? t('note.kindTodo') : t('note.empty'))}</p>
              </button>
              <p className="small warn">{left > 0 ? t('trash.daysLeft', { count: left }) : t('trash.today')}</p>
              <footer className="card-foot">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    void restoreNote(n.id);
                    showToast(t('trash.restored'), { kind: 'success' });
                  }}
                >
                  <Icon name="restore" size={16} />
                  {t('trash.restore')}
                </button>
                <button
                  type="button"
                  className="icon-btn danger-text"
                  aria-label={t('trash.deleteForever')}
                  title={t('trash.deleteForever')}
                  onClick={() => {
                    setAsking(n.id);
                  }}
                >
                  <Icon name="trash" size={18} />
                </button>
              </footer>
            </article>
          );
        })}
      </div>
      {asking && (
        <Confirm
          danger
          title={t(asking === 'all' ? 'trash.askAll' : 'trash.askOne')}
          body={t(asking === 'all' ? 'trash.confirmEmpty' : 'trash.confirmDelete', { count: notes.length })}
          confirm={t('trash.deleteForever')}
          cancel={t('trash.keep')}
          onConfirm={() => (asking === 'all' ? emptyTrash() : purgeNote(asking))}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}
