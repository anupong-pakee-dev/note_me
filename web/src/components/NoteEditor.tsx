import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { db } from '../lib/db.ts';
import { dropIfBlank, keepNote, restoreNote, setKind, updateNote } from '../lib/repo.ts';
import { closeNote } from '../lib/route.ts';
import { formatDateTime } from '../lib/dates.ts';
import { Icon } from './Icon.tsx';
import { TodoList } from './TodoList.tsx';
import { deleteWithUndo } from './NoteCard.tsx';
import { BudgetPanel } from './BudgetPanel.tsx';
import { useLinkedApp } from '../lib/linkedApp.ts';
import { showToast } from '../lib/toast.ts';
import { syncedSince, syncNow } from '../lib/sync.ts';

const SAVE_DELAY = 400;
/** Without a finished sync (offline, slow), how long to wait for a linked note that is not on this device yet. */
const MISSING_WAIT = 8000;
const MISSING_RETRY = 500;

// Auto-saves while typing (FR-1.2). Writes go to the local DB, so "saved"
// is true immediately; syncing happens separately.
export function NoteEditor({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const note = useLiveQuery(async () => (await db.notes.get(id)) ?? null, [id]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = useRef(false);
  const latest = useRef({ title: '', body: '' });
  const timer = useRef<number | undefined>(undefined);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const loaded = useRef(false);
  const linkedApp = useLinkedApp();
  const fetchedMissing = useRef(false);

  // Take values from the DB unless the user has unsaved typing.
  useEffect(() => {
    if (!note || dirty.current) return;
    setTitle(note.title);
    setBody(note.body);
    latest.current = { title: note.title, body: note.body };
    if (!loaded.current) {
      loaded.current = true;
      window.setTimeout(() => {
        if (note.kind === 'note') {
          const el = note.title || note.body ? bodyRef.current : titleRef.current;
          el?.focus({ preventScroll: true });
          if (el === bodyRef.current && el) el.setSelectionRange(el.value.length, el.value.length);
        } else titleRef.current?.focus({ preventScroll: true });
      }, 0);
    }
  }, [note]);

  // The note was purged (e.g. on another device): leave the editor. A link from the
  // budget app may name a note this device has not pulled yet, so sync once first.
  useEffect(() => {
    if (note !== null) return;
    if (loaded.current || fetchedMissing.current) {
      closeNote();
      return;
    }
    // Opened by link and not here yet: the editor appears as soon as sync brings it in.
    // Once a sync finished without it, the note is gone: say so at once instead of showing nothing.
    let left = false;
    const opened = Date.now();
    void (async () => {
      while (!left && !syncedSince(opened) && Date.now() - opened < MISSING_WAIT) {
        const rest = new Promise((r) => window.setTimeout(r, MISSING_RETRY));
        await syncNow();
        if (!syncedSince(opened)) await rest;
      }
      if (left || (await db.notes.get(id)) || left) return;
      fetchedMissing.current = true;
      showToast(t('toast.noteMissing'), { kind: 'warning', title: t('toast.noteMissingTitle') });
      closeNote();
    })();
    return () => {
      left = true;
    };
  }, [note, id]);

  const flush = async () => {
    window.clearTimeout(timer.current);
    if (!dirty.current) return;
    const values = { ...latest.current };
    await updateNote(id, values);
    if (latest.current.title === values.title && latest.current.body === values.body) dirty.current = false;
    setSaving(false);
  };

  // Save on close, and drop a new note nothing was written in. (Checked a moment later: in
  // development React unmounts and mounts again at once.)
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      void flush().then(() => window.setTimeout(() => !open.current && void dropIfBlank(id), 0));
    };
  }, []);

  const change = (patch: Partial<{ title: string; body: string }>) => {
    latest.current = { ...latest.current, ...patch };
    dirty.current = true;
    setSaving(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY);
  };

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [body, note?.kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        void flush().then(closeNote);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!note) return null;

  const close = () => void flush().then(closeNote);

  return (
    <div className="overlay-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <section className="editor" role="dialog" aria-modal="true" aria-label={note.title || t('note.untitled')}>
        <header className="editor-head">
          <button type="button" className="icon-btn" onClick={close} aria-label={t('note.close')}>
            <Icon name="back" size={22} />
          </button>
          <span className="muted small save-state" aria-live="polite">
            {saving ? t('note.saving') : t('note.saved')}
          </span>
          <div className="editor-actions">
            <div className="seg" role="group" aria-label={t('note.kind')}>
              {(['note', 'todo'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={note.kind === k ? 'on' : ''}
                  aria-pressed={note.kind === k}
                  title={note.kind === k ? undefined : t(k === 'todo' ? 'note.toTodo' : 'note.toNote')}
                  onClick={async () => {
                    if (note.kind === k) return;
                    await flush();
                    await setKind(id, k);
                  }}
                >
                  <Icon name={k === 'todo' ? 'todo' : 'notes'} size={16} />
                  {t(k === 'todo' ? 'note.kindTodo' : 'note.kindNote')}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="icon-btn danger-text"
              aria-label={t('note.delete')}
              title={t('note.delete')}
              onClick={async () => {
                keepNote(id);
                await flush();
                deleteWithUndo(id);
                closeNote();
              }}
            >
              <Icon name="trash" size={20} />
            </button>
            <button type="button" className="btn primary" onClick={close}>
              {t('note.done')}
            </button>
          </div>
        </header>

        {note.deleted_at && (
          <div className="banner">
            {t('note.inTrashBanner')}
            <button type="button" className="btn small" onClick={() => void restoreNote(id)}>
              {t('trash.restore')}
            </button>
          </div>
        )}

        <div className="editor-body">
          <input
            ref={titleRef}
            className="title-input"
            value={title}
            placeholder={t('note.titlePlaceholder')}
            aria-label={t('note.titlePlaceholder')}
            maxLength={1000}
            onChange={(e) => {
              setTitle(e.target.value);
              change({ title: e.target.value });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                bodyRef.current?.focus();
              }
            }}
          />
          {note.kind === 'note' ? (
            <textarea
              ref={bodyRef}
              className="body-input"
              value={body}
              placeholder={t('note.bodyPlaceholder')}
              aria-label={t('note.bodyPlaceholder')}
              onChange={(e) => {
                setBody(e.target.value);
                change({ body: e.target.value });
              }}
            />
          ) : (
            <TodoList noteId={id} />
          )}
        </div>

        {linkedApp && !note.deleted_at && (
          <BudgetPanel noteId={id} app={linkedApp} title={title} body={note.kind === 'note' ? body : ''} isTodo={note.kind === 'todo'} beforeSend={async () => {
            keepNote(id);
            await flush();
          }} />
        )}

        <footer className="editor-foot muted small">
          {t('note.updated', { date: formatDateTime(note.updated_at, i18n.language) })} · {t('note.created', { date: formatDateTime(note.created_at, i18n.language) })}
        </footer>
      </section>
    </div>
  );
}
