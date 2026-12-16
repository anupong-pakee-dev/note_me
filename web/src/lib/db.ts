import Dexie, { type Table } from 'dexie';
import type { Mutation, Note, TodoItem } from '../../../shared/model.ts';

/** A queued change waiting to be pushed. `key` = "table:id" for coalescing. */
export interface OutboxEntry extends Mutation {
  seq?: number;
  key: string;
  created_at: string;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

class LocalDB extends Dexie {
  notes!: Table<Note, string>;
  items!: Table<TodoItem, string>;
  outbox!: Table<OutboxEntry, number>;
  meta!: Table<MetaRow, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      notes: 'id, status, updated_at',
      items: 'id, note_id',
      outbox: '++seq, key, mid',
      meta: 'key',
    });
  }
}

const LEGACY_NAME = 'note_me'; // the single-user version kept one database for everybody
const nameFor = (userId: string) => `note_me_${userId}`;

/**
 * The app reads and writes here only; the network is never on the UI path.
 * One database per account (FR-9.7): another person signing in on the same
 * device never sees this account's notes or its unsynced changes. A live
 * binding: it points at the signed-in account's database.
 */
export let db: LocalDB = new LocalDB('note_me_signed_out');

/** The open in progress, so a second call for the same account waits for it instead of closing it. */
let opening: { name: string; done: Promise<void> } | null = null;

/** Opens the database of this account (called at sign-in and at start-up). */
export function openUserDb(userId: string): Promise<void> {
  const name = nameFor(userId);
  if (db.name === name && db.isOpen()) return Promise.resolve();
  if (opening?.name === name) return opening.done;
  db.close();
  db = new LocalDB(name);
  const target = db;
  const done = (async () => {
    await target.open();
    syncState.inflightMax = 0;
    await adoptLegacyDb();
    notifyChange();
  })().finally(() => {
    if (opening?.done === done) opening = null;
  });
  opening = { name, done };
  return done;
}

/** Closes the current database; nothing can read it until that account signs in again. */
export function closeUserDb(): void {
  opening = null;
  db.close();
  db = new LocalDB('note_me_signed_out');
  syncState.inflightMax = 0;
  notifyChange();
}

/**
 * Upgrade from the single-user version: unsynced changes left in the old
 * database go to the first account that signs in here (the old version had
 * only one person per server); with nothing pending, it is just removed.
 */
async function adoptLegacyDb(): Promise<void> {
  if (!(await Dexie.exists(LEGACY_NAME))) return;
  const old = new LocalDB(LEGACY_NAME);
  try {
    await old.open();
    if ((await old.outbox.count()) > 0 && (await db.notes.count()) === 0) {
      await db.transaction('rw', db.notes, db.items, db.outbox, async () => {
        await db.notes.bulkPut(await old.notes.toArray());
        await db.items.bulkPut(await old.items.toArray());
        await db.outbox.bulkAdd((await old.outbox.orderBy('seq').toArray()).map(({ seq: _s, ...e }) => e));
      });
    }
  } finally {
    old.close();
    await Dexie.delete(LEGACY_NAME);
  }
}

/** Deletes this account's database on this device (FR-9.6). */
export async function deleteUserDb(): Promise<void> {
  await db.delete();
  closeUserDb();
}

/** Outbox entries up to this seq are being pushed right now and must not be merged into. */
export const syncState = { inflightMax: 0 };

const listeners = new Set<() => void>();
let localVersion = 0;

export function onLocalChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Called after every write (local or pulled) so caches and the sync timer react. */
export function notifyChange(): void {
  localVersion++;
  for (const fn of listeners) fn();
}

export function getLocalVersion(): number {
  return localVersion;
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key);
  return row ? (row.value as T) : fallback;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

/** Asks the browser not to evict local data (important on iOS). */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
