import { type DB, type Row, tx, nowIso } from './index.ts';
import * as m001 from './migrations/001_init.ts';
import * as m002 from './migrations/002_multi_user.ts';
import * as m003 from './migrations/003_sso.ts';

type Step = string | ((db: DB) => void);

interface Migration {
  id: string;
  up: Step;
  down: Step;
}

/** Every schema change lives in a reversible migration file, applied in order. */
export const MIGRATIONS: Migration[] = [m001, m002, m003];

function run(db: DB, step: Step): void {
  if (typeof step === 'string') db.exec(step);
  else step(db);
}

function ensureTable(db: DB): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
}

export function appliedMigrations(db: DB): string[] {
  ensureTable(db);
  return (db.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as Row[]).map((r) => String(r.id));
}

export function migrate(db: DB): string[] {
  const done = new Set(appliedMigrations(db));
  const ran: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    // Table rebuilds need foreign keys off; they are checked again afterwards.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      tx(db, () => {
        run(db, m.up);
        const bad = db.prepare('PRAGMA foreign_key_check').all();
        if (bad.length) throw new Error(`Migration ${m.id} broke foreign keys`);
        db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(m.id, nowIso());
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    ran.push(m.id);
  }
  return ran;
}

export function rollback(db: DB, steps = 1): string[] {
  const done = appliedMigrations(db).reverse().slice(0, steps);
  for (const id of done) {
    const m = MIGRATIONS.find((x) => x.id === id);
    if (!m) throw new Error(`Unknown migration ${id}`);
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      tx(db, () => {
        run(db, m.down);
        db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return done;
}
