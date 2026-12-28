import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { compareItems, type Note, type TodoItem } from '../../../shared/model.ts';
import { previewText } from '../../../shared/convert.ts';
import { moveToActive, restoreNote, trashNote } from '../lib/repo.ts';
import { openNote } from '../lib/route.ts';
import { showToast } from '../lib/toast.ts';
import { formatDateTime } from '../lib/dates.ts';
import i18n from '../lib/i18n.ts';
import { Icon } from './Icon.tsx';

export interface Progress {
  done: number;
  total: number;
  items: TodoItem[];
}

export function deleteWithUndo(id: string): void {
  void trashNote(id);
  // A draggable card is easy to hit by mistake, so deleting is always undoable.
  showToast(i18n.t('note.deleted'), { action: { label: i18n.t('undo'), run: () => void restoreNote(id) } });
}

interface Props {
  note: Note;
  progress?: Progress;
  canReorder: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (delta: -1 | 1) => void;
}

export function NoteCard({ note, progress, canReorder, isFirst, isLast, onMove }: Props) {
  const { t, i18n } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: note.id });

  const style = { transform: CSS.Transform.toString(transform), transition };

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      openNote(note.id);
      return;
    }
    listeners?.onKeyDown?.(e);
  }

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={`card ${isDragging ? 'dragging' : ''} ${note.status === 'inbox' ? 'inbox' : ''}`}
      {...attributes}
      {...listeners}
      aria-label={note.title || previewText(note.body, 60) || t('note.untitled')}
      onKeyDown={onKeyDown}
      onClick={() => openNote(note.id)}
    >
      <CardBody note={note} progress={progress} />
      <div className="card-corner" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <CardMenu
          items={[
            { label: t('note.open'), run: () => openNote(note.id) },
            ...(canReorder && !isFirst ? [{ label: t('note.moveUp'), run: () => onMove(-1) }] : []),
            ...(canReorder && !isLast ? [{ label: t('note.moveDown'), run: () => onMove(1) }] : []),
            { label: t('note.delete'), run: () => deleteWithUndo(note.id), danger: true },
          ]}
        />
      </div>
      {note.status === 'inbox' && (
        <footer className="card-foot" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <span className="muted small">{formatDateTime(note.created_at, i18n.language)}</span>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              void moveToActive(note.id);
              showToast(t('note.movedToAll'), { kind: 'success' });
            }}
          >
            <Icon name="notes" size={16} />
            {t('note.moveToAll')}
          </button>
        </footer>
      )}
    </article>
  );
}

export function CardBody({ note, progress }: { note: Note; progress?: Progress }) {
  const { t } = useTranslation();
  if (note.kind === 'todo') {
    const items = (progress?.items ?? []).slice().sort(compareItems);
    return (
      <div className="card-body">
        <div className="card-title-row">
          {note.title ? <h3>{note.title}</h3> : <span />}
          {progress && progress.total > 0 && (
            <span className={`progress ${progress.done === progress.total ? 'complete' : ''}`}>
              {progress.done}/{progress.total}
            </span>
          )}
        </div>
        <ul className="card-items">
          {items.slice(0, 6).map((it) => (
            <li key={it.id} className={it.done ? 'done' : ''}>
              <span className="box" aria-hidden="true">{it.done && <Icon name="check" size={12} />}</span>
              {it.text || ' '}
            </li>
          ))}
          {items.length > 6 && <li className="muted">…</li>}
        </ul>
      </div>
    );
  }
  return (
    <div className="card-body">
      {note.title && <h3>{note.title}</h3>}
      <p className="preview">{previewText(note.body, 400) || <span className="muted">{t('note.empty')}</span>}</p>
    </div>
  );
}

function CardMenu({ items }: { items: { label: string; run: () => void; danger?: boolean }[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className="icon-btn small"
        aria-label={t('note.menu')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      >
        <Icon name="more" size={20} />
      </button>
      {open && (
        <div className="menu-list" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={it.danger ? 'danger' : ''}
              onClick={() => {
                setOpen(false);
                it.run();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
