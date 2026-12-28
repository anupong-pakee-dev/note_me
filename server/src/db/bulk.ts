import type { DB, Row } from './index.ts';

/** Every table with data, parents before children (foreign keys). */
export const TABLES = [
  'users', 'notes', 'todo_items', 'sessions', 'auth_attempts', 'email_tokens', 'invites', 'mail_outbox',
  'audit_log', 'tombstones', 'applied_mutations', 'sso_codes', 'job_runs',
] as const;
export type Table = (typeof TABLES)[number];

/** Tables whose id the database hands out. */
const IDENTITY: Table[] = ['auth_attempts', 'mail_outbox', 'audit_log'];

const BATCH_CHARS = 4_000_000;

/** Inserts rows that all have the same columns, many at a time. */
export async function insertRows(db: DB, table: Table, rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]!).map((c) => `"${c.replaceAll('"', '""')}"`).join(', ');
  const insert = db.prepare(`INSERT INTO ${table} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${table}, ?::json)`);
  let batch: string[] = [];
  let size = 0;
  const flush = async () => {
    if (batch.length) await insert.run(`[${batch.join(',')}]`);
    batch = [];
    size = 0;
  };
  for (const row of rows) {
    const json = JSON.stringify(row, (_k, v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v)); // no NUL in PostgreSQL text
    if (size + json.length > BATCH_CHARS) await flush();
    batch.push(json);
    size += json.length;
  }
  await flush();
  if (IDENTITY.includes(table)) {
    await db.prepare(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX(id) FROM ${table}))`).get();
  }
}
