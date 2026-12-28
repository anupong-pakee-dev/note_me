import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import {
  DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { db } from '../lib/db.ts';
import { addItem, deleteItem, moveItemBetween, toggleItem, undeleteItem, updateItemText } from '../lib/repo.ts';
import { announceItemChecked, useRecordedItems } from '../lib/budgetLinks.ts';
import { showToast } from '../lib/toast.ts';
import { Icon } from './Icon.tsx';
import { BIN_ID, DropBin, useBinCollision } from './DropBin.tsx';
import { compareItems, type TodoItem } from '../../../shared/model.ts';

export function TodoList({ noteId }: { noteId: string }) {
  const { t } = useTranslation();
  const all = useLiveQuery(() => db.items.where('note_id').equals(noteId).toArray(), [noteId]) ?? [];
  const live = all.filter((i) => !i.deleted_at).sort(compareItems);
  const undone = live.filter((i) => !i.done);
  const done = live.filter((i) => i.done);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dragging, setDragging] = useState(false);
  const bin = useBinCollision();

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd(e: DragEndEvent) {
    setDragging(false);
    const id = String(e.active.id);
    const over = e.over ? String(e.over.id) : null;
    if (!over || over === id) return;
    if (over === BIN_ID) {
      const item = undone.find((i) => i.id === id);
      if (item) remove(item, false);
      return;
    }
    const from = undone.findIndex((i) => i.id === id);
    const to = undone.findIndex((i) => i.id === over);
    if (from < 0 || to < 0) return;
    const arr = arrayMove(undone, from, to);
    void moveItemBetween(id, arr[to - 1]?.position ?? null, arr[to + 1]?.position ?? null);
  }

  function remove(item: TodoItem, focusPrev: boolean) {
    const list = item.done ? done : undone;
    const i = list.findIndex((x) => x.id === item.id);
    void deleteItem(item.id);
    if (focusPrev) setFocusId(list[i - 1]?.id ?? list[i + 1]?.id ?? null);
    // Deleted items skip the trash; a short undo is offered instead (FR-7.5).
    showToast(t('todo.itemDeleted'), { action: { label: t('undo'), run: () => void undeleteItem(item.id) } });
  }

  const row = (item: TodoItem) => (
    <ItemRow
      key={item.id}
      item={item}
      focus={focusId === item.id}
      onFocused={() => setFocusId(null)}
      onEnter={async () => setFocusId(await addItem(noteId, item.id))}
      onRemove={(focusPrev) => remove(item, focusPrev)}
      sortable={!item.done}
    />
  );

  function addDraft() {
    const text = draft;
    setDraft('');
    void addItem(noteId, null, text);
  }

  return (
    <div className="todo">
      <DndContext
        sensors={sensors}
        collisionDetection={bin.detect}
        onDragStart={() => {
          bin.reset();
          setDragging(true);
        }}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(false)}
      >
        <SortableContext items={undone.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          <ul className="todo-list">{undone.map(row)}</ul>
        </SortableContext>
        {dragging && <DropBin releaseLabel={t('bin.releaseItem')} />}
      </DndContext>

      <div className="todo-add">
        <input
          value={draft}
          placeholder={t('todo.addItem')}
          aria-label={t('todo.addItem')}
          enterKeyHint="enter"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && draft.trim()) {
              e.preventDefault();
              addDraft();
            }
          }}
        />
        <button type="button" className="send-btn small" disabled={!draft.trim()} aria-label={t('todo.addItem')} title={t('todo.addItem')} onClick={addDraft}>
          <Icon name="plus" size={18} />
        </button>
      </div>

      {done.length > 0 && (
        <>
          <p className="muted small done-head">{t('todo.doneCount', { count: done.length })}</p>
          <ul className="todo-list done">{done.map(row)}</ul>
        </>
      )}
    </div>
  );
}

interface RowProps {
  item: TodoItem;
  focus: boolean;
  sortable: boolean;
  onFocused: () => void;
  onEnter: () => Promise<void>;
  onRemove: (focusPrev: boolean) => void;
}

function ItemRow({ item, focus, sortable, onFocused, onEnter, onRemove }: RowProps) {
  const { t } = useTranslation();
  const recorded = useRecordedItems(item.note_id);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: !sortable });
  const [text, setText] = useState(item.text);
  const dirty = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!dirty.current) setText(item.text);
  }, [item.text]);

  useEffect(() => {
    if (focus) {
      input.current?.focus();
      onFocused();
    }
  }, [focus]);

  const flush = async () => {
    window.clearTimeout(timer.current);
    if (!dirty.current) return;
    await updateItemText(item.id, input.current?.value ?? text);
    dirty.current = false;
  };
  useEffect(() => () => void flush(), []);

  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`todo-item ${item.done ? 'done' : ''} ${isDragging ? 'dragging' : ''}`}>
      {sortable ? (
        <button type="button" className="handle" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={t('todo.drag')}>
          <Icon name="grip" size={18} />
        </button>
      ) : (
        <span className="handle placeholder" />
      )}
      <input
        type="checkbox"
        checked={item.done}
        onChange={(e) => {
          void toggleItem(item.id, e.target.checked);
          // The budget panel may ask whether to record it; nothing is sent from here.
          if (e.target.checked) announceItemChecked({ noteId: item.note_id, itemId: item.id, text });
        }}
        aria-label={text || t('todo.itemPlaceholder')}
      />
      <input
        ref={input}
        className="item-text"
        value={text}
        placeholder={t('todo.itemPlaceholder')}
        maxLength={10000}
        enterKeyHint="next"
        onChange={(e) => {
          setText(e.target.value);
          dirty.current = true;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void flush(), 300);
        }}
        onBlur={() => void flush()}
        onKeyDown={async (e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            await flush();
            await onEnter(); // Enter adds the next item right away (FR-2.3)
          } else if (e.key === 'Backspace' && text === '') {
            e.preventDefault();
            onRemove(true);
          }
        }}
      />
      {recorded.has(item.id) && (
        <span className="tag item-recorded" title={t('budget.itemRecorded')}>
          ฿
        </span>
      )}
      <button type="button" className="icon-btn small" onClick={() => onRemove(false)} aria-label={t('todo.deleteItem')}>
        <Icon name="close" size={18} />
      </button>
    </li>
  );
}
