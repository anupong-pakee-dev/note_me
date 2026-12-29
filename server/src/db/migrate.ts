import { type DB, tx, nowIso } from './index.ts';
import * as m001 from './migrations/001_init.ts';
import * as m002 from './migrations/002_locale_ja.ts';

interface Migration {
  id: string;
  up: string;
  down: string;
}

/** Every schema change lives in a reversible migration file, applied in order. */
export const MIGRATIONS: Migration[] = [m001, m002];

/** One process at a time changes the schema; the lock ends with the transaction. */
async function begin(db: DB): Promise<void> {
  await db.exec('SELECT pg_advisory_xact_lock(7266583)');
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT COLLATE "C" PRIMARY KEY, applied_at TEXT NOT NULL)');
}

export async function appliedMigrations(db: DB): Promise<string[]> {
  return (await db.prepare('SELECT id FROM schema_migrations ORDER BY id').all()).map((r) => String(r.id));
}

export function migrate(db: DB): Promise<string[]> {
  return tx(db, async () => {
    await begin(db);
    const done = new Set(await appliedMigrations(db));
    const ran: string[] = [];
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await db.exec(m.up);
      await db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(m.id, nowIso());
      ran.push(m.id);
    }
    return ran;
  });
}

export function rollback(db: DB, steps = 1): Promise<string[]> {
  return tx(db, async () => {
    await begin(db);
    const done = (await appliedMigrations(db)).reverse().slice(0, steps);
    for (const id of done) {
      const m = MIGRATIONS.find((x) => x.id === id);
      if (!m) throw new Error(`Unknown migration ${id}`);
      await db.exec(m.down);
      await db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
    }
    return done;
  });
}
