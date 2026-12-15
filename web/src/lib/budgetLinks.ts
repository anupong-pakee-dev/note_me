import { useSyncExternalStore } from 'react';

// Which to-do items of a note already became an entry or deposit in the linked budget
// app (as the budget panel last heard), so the list can mark them. Also the event a
// ticked item sends, which the panel turns into a question — never into a save.

export const ITEM_CHECKED = 'note-me:item-checked';

export interface ItemChecked {
  noteId: string;
  itemId: string;
  text: string;
}

let recorded = new Map<string, Set<string>>();
const subs = new Set<() => void>();
const EMPTY = new Set<string>();

export function setRecordedItems(noteId: string, ids: Iterable<string>): void {
  recorded = new Map(recorded).set(noteId, new Set(ids));
  subs.forEach((fn) => fn());
}

export function useRecordedItems(noteId: string): Set<string> {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => recorded.get(noteId) ?? EMPTY,
  );
}

export function announceItemChecked(detail: ItemChecked): void {
  window.dispatchEvent(new CustomEvent<ItemChecked>(ITEM_CHECKED, { detail }));
}
