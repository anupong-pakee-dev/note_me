import { DatabaseSync } from 'node:sqlite';
import { type DB, type Row, tx } from '../../db/index.ts';
import { insertRows } from '../../db/bulk.ts';

/**
 * Brings the accounts and notes of a SQLite file (note_me up to version 1.0) into this
 * database, which must not have accounts yet. The file is only read. Passwords keep
 * working; people sign in again on each device (sessions are not copied).
 */
export async function importSqlite(db: DB, file: string): Promise<{ users: number; notes: number; items: number }> {
  const old = new DatabaseSync(file, { readOnly: true });
  try {
    const done = old.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get()
      ? (old.prepare('SELECT id FROM schema_migrations').all() as Row[]).map((r) => r.id)
      : [];
    if (!done.includes('002_multi_user')) throw new Error('Not a note_me database, or one from before accounts existed');
    const all = (table: string) => old.prepare(`SELECT * FROM ${table}`).all() as Row[];
    // Every change number so far came from one counter; each account goes on from there,
    // so devices that already synced keep their place.
    const seq = (old.prepare('SELECT seq FROM sync_counter WHERE id = 1').get() as Row).seq;
    const users = all('users').map((u) => ({ ...u, email: String(u.email).toLowerCase(), sync_seq: seq }));
    const notes = all('notes');
    const items = all('todo_items');
    await tx(db, async () => {
      if (await db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new Error('The target database already has accounts: import into an empty one');
      await insertRows(db, 'users', users);
      await insertRows(db, 'notes', notes);
      await insertRows(db, 'todo_items', items);
      await insertRows(db, 'tombstones', all('tombstones'));
      await insertRows(db, 'applied_mutations', all('applied_mutations'));
      await insertRows(db, 'invites', all('invites'));
    });
    return { users: users.length, notes: notes.length, items: items.length };
  } finally {
    old.close();
  }
}
