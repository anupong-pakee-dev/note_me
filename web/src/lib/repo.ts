// Every local write goes through here: update IndexedDB at once, queue the
// change in the outbox, and let the sync engine push it later.

import { db, deleteUserDb, notifyChange, syncState, type OutboxEntry } from './db.ts';
import { TEXT_FIELDS, comparePosition, type Note, type TableName, type TodoItem } from '../../../shared/model.ts';
import { keyBetween, keysBetween } from '../../../shared/position.ts';
import { bodyToItems, itemsToBody } from '../../../shared/convert.ts';

export const newId = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Queues a change. Several edits to the same record before it is pushed are
 * merged into one entry, keeping the oldest `base` so conflicts are judged
 * against what the server had when editing started.
 */
async function enqueue(table: TableName, id: string, op: 'upsert' | 'purge', changes?: Record<string, unknown>, prev?: Note | TodoItem): Promise<void> {
  const key = `${table}:${id}`;
  const base: Record<string, unknown> = {};
  if (prev && changes) for (const f of TEXT_FIELDS[table]) if (f in changes) base[f] = (prev as any)[f];
  if (op === 'upsert') {
    const pending = await db.outbox.where('key').equals(key).last();
    if (pending && pending.op === 'upsert' && pending.seq! > syncState.inflightMax) {
      await db.outbox.update(pending.seq!, {
        changes: { ...pending.changes, ...changes },
        base: pending.base ? { ...base, ...pending.base } : undefined,
      });
      return;
    }
  }
  const entry: OutboxEntry = {
    mid: newId(),
    table,
    op,
    id,
    key,
    base_version: prev ? prev.version : null,
    base: prev ? base : undefined,
    changes,
    created_at: nowIso(),
  };
  await db.outbox.add(entry);
}

async function write<T>(fn: () => Promise<T>): Promise<T> {
  const r = await db.transaction('rw', [db.notes, db.items, db.outbox], fn);
  notifyChange();
  return r;
}

// ---------- positions ----------

async function liveNotes(status: Note['status']): Promise<Note[]> {
  return (await db.notes.where('status').equals(status).toArray()).filter((n) => !n.deleted_at).sort(comparePosition);
}

export async function topPosition(): Promise<string> {
  const notes = await liveNotes('active');
  return keyBetween(null, notes[0]?.position ?? null);
}

// ---------- notes ----------

function newNote(fields: Partial<Note>): Note {
  const now = nowIso();
  return {
    id: newId(),
    kind: 'note',
    title: '',
    body: '',
    status: 'active',
    position: 'a0',
    meta: {},
    version: 0,
    server_seq: 0,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    ...fields,
  };
}

async function insertNote(note: Note): Promise<void> {
  await db.notes.put(note);
  const { id: _i, version: _v, server_seq: _s, updated_at: _u, ...changes } = note;
  await enqueue('notes', note.id, 'upsert', changes);
}

export async function createNote(fields: Partial<Note> = {}): Promise<string> {
  return write(async () => {
    const note = newNote({ position: await topPosition(), ...fields });
    await insertNote(note);
    return note.id;
  });
}

const blank = new Set<string>();

/** A note for the "new" button. Closing it untouched removes it again (see dropIfBlank). */
export async function createBlankNote(): Promise<string> {
  const id = await createNote();
  blank.add(id);
  return id;
}

/** Something outside the note's own text refers to it now, so it stays even without text. */
export function keepNote(id: string): void {
  blank.delete(id);
}

/** Removes a note made with the "new" button if nothing was written in it. */
export async function dropIfBlank(id: string): Promise<void> {
  if (!blank.delete(id)) return;
  const note = await db.notes.get(id);
  if (!note || note.deleted_at || note.title.trim() || note.body.trim()) return;
  if (await db.items.where('note_id').equals(id).filter((i) => !i.deleted_at).count()) return;
  await trashNote(id); // the server only purges what is in the trash
  await purgeNote(id);
}

/** Quick capture: straight into the inbox, no title needed (FR-4). */
export async function captureNote(text: string): Promise<string | null> {
  if (!text.trim()) return null;
  return createNote({ status: 'inbox', body: text });
}

async function patchNote(id: string, changes: Partial<Note>): Promise<void> {
  const prev = await db.notes.get(id);
  if (!prev) return;
  const real: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(changes)) if (!same((prev as any)[k], v)) real[k] = v;
  if (!Object.keys(real).length) return;
  await db.notes.update(id, { ...real, updated_at: nowIso() });
  await enqueue('notes', id, 'upsert', real, prev);
}

export async function updateNote(id: string, changes: Partial<Pick<Note, 'title' | 'body' | 'status' | 'position' | 'meta'>>): Promise<void> {
  await write(() => patchNote(id, changes));
}

export async function moveNoteBetween(id: string, prev: string | null, next: string | null): Promise<void> {
  await updateNote(id, { position: keyBetween(prev, next) });
}

/** Inbox -> top of "All" (FR-4.8). */
export async function moveToActive(id: string): Promise<void> {
  await write(async () => patchNote(id, { status: 'active', position: await topPosition() }));
}

export async function trashNote(id: string): Promise<void> {
  await write(() => patchNote(id, { deleted_at: nowIso() }));
}

export async function restoreNote(id: string): Promise<void> {
  await write(() => patchNote(id, { deleted_at: null }));
}

export async function purgeNote(id: string): Promise<void> {
  await write(async () => {
    await db.items.where('note_id').equals(id).delete();
    await db.notes.delete(id);
    await enqueue('notes', id, 'purge');
  });
}

export async function emptyTrash(): Promise<void> {
  const ids = (await db.notes.toArray()).filter((n) => n.deleted_at).map((n) => n.id);
  for (const id of ids) await purgeNote(id);
}

async function liveItems(noteId: string): Promise<TodoItem[]> {
  return (await db.items.where('note_id').equals(noteId).toArray()).filter((i) => !i.deleted_at).sort(comparePosition);
}

/** Note <-> to-do without losing text (FR-2.6). */
export async function setKind(id: string, kind: Note['kind']): Promise<void> {
  await write(async () => {
    const note = await db.notes.get(id);
    if (!note || note.kind === kind) return;
    const now = nowIso();
    if (kind === 'todo') {
      const existing = await liveItems(id);
      const parsed = bodyToItems(note.body);
      const keys = keysBetween(existing.at(-1)?.position ?? null, null, parsed.length);
      for (let i = 0; i < parsed.length; i++) {
        await insertItem({ ...newItem(id, keys[i]!), text: parsed[i]!.text, done: parsed[i]!.done, done_at: parsed[i]!.done ? now : null });
      }
      await patchNote(id, { kind: 'todo', body: '' });
    } else {
      const items = await liveItems(id);
      for (const it of items) await patchItem(it.id, { deleted_at: now });
      await patchNote(id, { kind: 'note', body: itemsToBody(items) });
    }
  });
}

// ---------- to-do items ----------

function newItem(noteId: string, position: string): TodoItem {
  const now = nowIso();
  return { id: newId(), note_id: noteId, text: '', done: false, done_at: null, position, version: 0, server_seq: 0, created_at: now, updated_at: now, deleted_at: null };
}

async function insertItem(item: TodoItem): Promise<void> {
  await db.items.put(item);
  const { id: _i, version: _v, server_seq: _s, updated_at: _u, ...changes } = item;
  await enqueue('items', item.id, 'upsert', changes);
}

async function patchItem(id: string, changes: Partial<TodoItem>): Promise<void> {
  const prev = await db.items.get(id);
  if (!prev) return;
  const real: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(changes)) if (!same((prev as any)[k], v)) real[k] = v;
  if (!Object.keys(real).length) return;
  await db.items.update(id, { ...real, updated_at: nowIso() });
  await enqueue('items', id, 'upsert', real, prev);
}

/** Adds an item right after `afterId` (or at the end). Returns the new id. */
export async function addItem(noteId: string, afterId: string | null, text = ''): Promise<string> {
  return write(async () => {
    const items = await liveItems(noteId);
    let pos: string;
    if (afterId) {
      const i = items.findIndex((x) => x.id === afterId);
      pos = keyBetween(items[i]?.position ?? null, items[i + 1]?.position ?? null);
    } else {
      // Finished items are shown last anyway, so "the end" is after every item.
      pos = keyBetween(items.at(-1)?.position ?? null, null);
    }
    const item = { ...newItem(noteId, pos), text };
    await insertItem(item);
    return item.id;
  });
}

export async function updateItemText(id: string, text: string): Promise<void> {
  await write(() => patchItem(id, { text }));
}

export async function toggleItem(id: string, done: boolean): Promise<void> {
  await write(() => patchItem(id, { done, done_at: done ? nowIso() : null }));
}

export async function deleteItem(id: string): Promise<void> {
  await write(() => patchItem(id, { deleted_at: nowIso() }));
}

export async function undeleteItem(id: string): Promise<void> {
  await write(() => patchItem(id, { deleted_at: null }));
}

export async function moveItemBetween(id: string, prev: string | null, next: string | null): Promise<void> {
  await write(() => patchItem(id, { position: keyBetween(prev, next) }));
}

// ---------- applying server data ----------

/** Pending local changes win over pulled data until they are pushed. */
async function pendingChanges(key: string): Promise<Record<string, unknown> | null> {
  const entries = await db.outbox.where('key').equals(key).toArray();
  if (!entries.length) return null;
  if (entries.some((e) => e.op === 'purge')) return { __purged: true };
  return Object.assign({}, ...entries.map((e) => e.changes ?? {}));
}

export async function applyRemote(data: { notes: Note[]; items: TodoItem[]; purged: { table: TableName; id: string }[] }): Promise<void> {
  await db.transaction('rw', [db.notes, db.items, db.outbox], async () => {
    for (const n of data.notes) {
      const pending = await pendingChanges(`notes:${n.id}`);
      if (pending?.__purged) continue;
      await db.notes.put(pending ? { ...n, ...pending } : n);
    }
    for (const it of data.items) {
      const pending = await pendingChanges(`items:${it.id}`);
      if (pending?.__purged) continue;
      await db.items.put(pending ? { ...it, ...pending } : it);
    }
    for (const p of data.purged) {
      if (p.table === 'notes') {
        await db.notes.delete(p.id);
        await db.items.where('note_id').equals(p.id).delete();
      } else {
        await db.items.delete(p.id);
      }
    }
  });
  if (data.notes.length || data.items.length || data.purged.length) notifyChange();
}

/** Clears this account's data on this device (logout on a borrowed device, FR-9.6). */
export async function clearLocalData(): Promise<void> {
  await deleteUserDb();
}
