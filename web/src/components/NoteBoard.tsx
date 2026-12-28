import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useDroppable, useSensor, useSensors,
  type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { db } from '../lib/db.ts';
import { createNote, moveNoteBetween, moveToActive } from '../lib/repo.ts';
import { openNote } from '../lib/route.ts';
import { comparePosition, type Note } from '../../../shared/model.ts';
import { BIN_ID, DropBin, useBinCollision } from './DropBin.tsx';
import { NoteCard, CardBody, deleteWithUndo, type Progress } from './NoteCard.tsx';
import { TrashView } from './TrashView.tsx';

export type Tab = 'inbox' | 'active' | 'trash';

const DROP_ALL = 'drop:active';
const PAGE = 200;
const noShift = () => null; // inbox cards can be dragged to the "All" tab but not reordered

export function NoteBoard({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(PAGE);
  const [activeId, setActiveId] = useState<string | null>(null);

  const status = tab === 'inbox' ? 'inbox' : 'active';
  const notes = useLiveQuery(
    async () => {
      const list = (await db.notes.where('status').equals(status).toArray()).filter((n) => !n.deleted_at);
      return status === 'inbox' ? list.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) : list.sort(comparePosition);
    },
    [status],
  );
  const inboxCount = useLiveQuery(() => db.notes.where('status').equals('inbox').filter((n) => !n.deleted_at).count(), [], 0);

  const visible = useMemo(() => (notes ?? []).slice(0, limit), [notes, limit]);
  const todoIds = visible.filter((n) => n.kind === 'todo').map((n) => n.id);
  const progress = useLiveQuery(
    async () => {
      const map = new Map<string, Progress>();
      if (!todoIds.length) return map;
      const items = await db.items.where('note_id').anyOf(todoIds).toArray();
      for (const it of items) {
        if (it.deleted_at) continue;
        let p = map.get(it.note_id);
        if (!p) map.set(it.note_id, (p = { done: 0, total: 0, items: [] }));
        p.total++;
        if (it.done) p.done++;
        p.items.push(it);
      }
      return map;
    },
    [todoIds.join(',')],
  );

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // Long-press on touch, so dragging never fights with scrolling (FR-3.3).
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );

  const bin = useBinCollision();

  function onDragStart(e: DragStartEvent) {
    bin.reset();
    setActiveId(String(e.active.id));
    navigator.vibrate?.(15);
  }

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const id = String(e.active.id);
    const over = e.over ? String(e.over.id) : null;
    if (!over) return;
    if (over === BIN_ID) {
      deleteWithUndo(id);
      return;
    }
    if (over === DROP_ALL) {
      if (status === 'inbox') void moveToActive(id);
      return;
    }
    if (status !== 'active' || over === id || !notes) return;
    const from = notes.findIndex((n) => n.id === id);
    const to = notes.findIndex((n) => n.id === over);
    if (from < 0 || to < 0) return;
    const arr = arrayMove(notes, from, to);
    void moveNoteBetween(id, arr[to - 1]?.position ?? null, arr[to + 1]?.position ?? null);
  }

  /** Keyboard/menu alternative to dragging (accessibility). */
  function moveBy(id: string, delta: -1 | 1) {
    if (!notes) return;
    const from = notes.findIndex((n) => n.id === id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= notes.length) return;
    const arr = arrayMove(notes, from, to);
    void moveNoteBetween(id, arr[to - 1]?.position ?? null, arr[to + 1]?.position ?? null);
  }

  const activeNote = activeId ? notes?.find((n) => n.id === activeId) : undefined;

  return (
    <DndContext
      sensors={sensors}
      accessibility={{ screenReaderInstructions: { draggable: t('note.dragHint') } }}
      collisionDetection={bin.detect} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
      <div className="board-head">
        <nav className="tabs" role="tablist" aria-label={t('tabs.label')}>
          <TabButton id="inbox" tab={tab} onTab={onTab}>
            {t('tabs.inbox')} {inboxCount > 0 && <span className="count">{inboxCount}</span>}
          </TabButton>
          <AllTab tab={tab} onTab={onTab} dropActive={tab === 'inbox' && !!activeId} />
          <TabButton id="trash" tab={tab} onTab={onTab}>
            {t('tabs.trash')}
          </TabButton>
        </nav>
        {tab === 'active' && (
          <button type="button" className="btn primary" onClick={async () => openNote(await createNote())}>
            + {t('note.new')}
          </button>
        )}
      </div>

      {tab === 'trash' ? (
        <TrashView />
      ) : notes && notes.length === 0 ? (
        <p className="empty">{t(tab === 'inbox' ? 'empty.inbox' : 'empty.all')}</p>
      ) : (
        <SortableContext items={visible.map((n) => n.id)} strategy={status === 'inbox' ? noShift : rectSortingStrategy}>
          <div className="grid">
            {visible.map((n, i) => (
              <NoteCard
                key={n.id}
                note={n}
                progress={progress?.get(n.id)}
                canReorder={status === 'active'}
                isFirst={i === 0}
                isLast={i === (notes?.length ?? 0) - 1}
                onMove={(d) => moveBy(n.id, d)}
              />
            ))}
          </div>
          {notes && notes.length > limit && (
            <button type="button" className="btn wide load-more" onClick={() => setLimit(limit + PAGE)}>
              {t('loadMore', { count: notes.length - limit })}
            </button>
          )}
        </SortableContext>
      )}

      {activeId && <DropBin releaseLabel={t('bin.releaseNote')} />}
      <DragOverlay>{activeNote ? <div className="card overlay"><CardBody note={activeNote} progress={progress?.get(activeNote.id)} /></div> : null}</DragOverlay>
    </DndContext>
  );
}

function TabButton({ id, tab, onTab, children }: { id: Tab; tab: Tab; onTab: (t: Tab) => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={tab === id} className={`tab ${tab === id ? 'on' : ''}`} onClick={() => onTab(id)}>
      {children}
    </button>
  );
}

/** The "All" tab is also a drop target while dragging from the inbox (FR-4.8). */
function AllTab({ tab, onTab, dropActive }: { tab: Tab; onTab: (t: Tab) => void; dropActive: boolean }) {
  const { t } = useTranslation();
  const { setNodeRef, isOver } = useDroppable({ id: DROP_ALL, disabled: !dropActive });
  return (
    <span ref={setNodeRef} className={`drop-wrap ${dropActive ? 'drop-ready' : ''} ${isOver ? 'drop-over' : ''}`}>
      <TabButton id="active" tab={tab} onTab={onTab}>
        {dropActive ? t('dropToAll') : t('tabs.all')}
      </TabButton>
    </span>
  );
}

export type { Note };
