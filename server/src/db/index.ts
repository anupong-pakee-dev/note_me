import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

// PostgreSQL, through one small interface with two drivers: `pg` for a real server
// (DATABASE_URL, e.g. Neon) and PGlite (PostgreSQL embedded in this process) for
// development and tests. The SQL is the same for both.

export type Row = Record<string, any>;

export interface Statement {
  get(...params: unknown[]): Promise<Row | undefined>;
  all(...params: unknown[]): Promise<Row[]>;
  run(...params: unknown[]): Promise<{ changes: number }>;
}

export interface DB {
  /** Placeholders are `?` (in order) or `?1`, `?2` (by number). */
  prepare(sql: string): Statement;
  /** Runs one or more statements without parameters. */
  exec(sql: string): Promise<void>;
  /** Runs fn in a transaction; use tx(). */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  /** Runs fn once the current transaction is committed (at once when there is none), outside of it. */
  afterCommit(fn: () => void): void;
  close(): Promise<void>;
}

interface Client {
  query(sql: string, params: unknown[]): Promise<{ rows: Row[]; changes: number }>;
  exec(sql: string): Promise<void>;
}

interface Driver extends Client {
  /** BEGIN … COMMIT on one connection; ROLLBACK when fn throws. */
  begin<T>(fn: (client: Client) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const numbered = new Map<string, string>();

/** `?` / `?1` -> `$1`; text inside quotes is left alone. */
function toNumbered(sql: string): string {
  let out = numbered.get(sql);
  if (out === undefined) {
    let n = 0;
    out = sql.replace(/'[^']*'|\?(\d+)?/g, (m, num?: string) => (m[0] === "'" ? m : `$${num ?? ++n}`));
    numbered.set(sql, out);
  }
  return out;
}

/** PostgreSQL text cannot hold a NUL character, so it is dropped. */
const toParam = (v: unknown) => (typeof v === 'string' && v.includes('\0') ? v.replaceAll('\0', '') : v);

function createDb(driver: Driver): DB {
  // The transaction travels with the async call chain, so every service called inside
  // tx() uses its connection without being handed one.
  const current = new AsyncLocalStorage<{ client: Client; depth: number; hooks: (() => void)[] } | undefined>();
  const client = (): Client => current.getStore()?.client ?? driver;

  return {
    prepare(text) {
      const sql = toNumbered(text);
      const query = (params: unknown[]) => client().query(sql, params.map(toParam));
      return {
        get: async (...params) => (await query(params)).rows[0],
        all: async (...params) => (await query(params)).rows,
        run: async (...params) => ({ changes: (await query(params)).changes }),
      };
    },
    exec: (sql) => client().exec(sql),
    async transaction(fn) {
      const outer = current.getStore();
      if (outer) {
        const sp = `sp${outer.depth}`;
        await outer.client.exec(`SAVEPOINT ${sp}`);
        const hooks = outer.hooks.length;
        outer.depth++;
        try {
          const result = await fn();
          await outer.client.exec(`RELEASE ${sp}`);
          return result;
        } catch (err) {
          outer.hooks.length = hooks;
          await outer.client.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
          throw err;
        } finally {
          outer.depth--;
        }
      }
      const hooks: (() => void)[] = [];
      const result = await driver.begin((c) => current.run({ client: c, depth: 0, hooks }, fn));
      for (const hook of hooks) hook();
      return result;
    },
    afterCommit(fn) {
      const store = current.getStore();
      if (store) store.hooks.push(fn);
      else fn();
    },
    close: () => driver.close(),
  };
}

const INT8 = 20;
const toNumber = (v: string) => Number(v); // COUNT, SUM and sequence numbers all fit

function pgDriver(connectionString: string, onPool?: (pool: pg.Pool) => void): Driver {
  const pool = new pg.Pool({
    connectionString,
    types: { getTypeParser: (oid: number, format?: any) => (oid === INT8 ? toNumber : pg.types.getTypeParser(oid, format)) as any },
  });
  onPool?.(pool);
  // A hosted database drops idle connections when it goes to sleep. Without a listener
  // that would end the process; the pool opens a new connection for the next query.
  const lost = (err: Error) => console.warn(`PostgreSQL connection lost: ${err.message}`);
  pool.on('error', lost);
  const wrap = (q: pg.Pool | pg.PoolClient): Client => ({
    async query(sql, params) {
      const r = await q.query(sql, params);
      return { rows: r.rows, changes: r.rowCount ?? 0 };
    },
    async exec(sql) {
      await q.query(sql);
    },
  });
  return {
    ...wrap(pool),
    async begin(fn) {
      const c = await pool.connect();
      c.on('error', lost); // the pool only listens while the connection is idle
      let broken = false;
      try {
        await c.query('BEGIN');
        const result = await fn(wrap(c));
        await c.query('COMMIT');
        return result;
      } catch (err) {
        await c.query('ROLLBACK').catch(() => (broken = true)); // the connection is gone: keep the first error
        throw err;
      } finally {
        c.off('error', lost);
        c.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** Two processes on one PGlite folder would damage it, so the folder is held by a lock file. */
function lockFolder(dir: string): () => void {
  const file = `${dir}.lock`;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const holder = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
  if (holder && holder !== process.pid) {
    let alive = true;
    try {
      process.kill(holder, 0);
    } catch (err) {
      alive = (err as NodeJS.ErrnoException).code === 'EPERM';
    }
    if (alive) throw new Error(`${dir} is in use by process ${holder}: stop the server first (or use PostgreSQL through DATABASE_URL)`);
  }
  fs.writeFileSync(file, String(process.pid));
  return () => fs.rmSync(file, { force: true });
}

async function pgliteDriver(dir?: string): Promise<Driver> {
  const { PGlite } = await import('@electric-sql/pglite'); // not needed, or shipped, with DATABASE_URL
  const unlock = dir ? lockFolder(dir) : () => {};
  const lite = await PGlite.create(dir, { parsers: { [INT8]: toNumber } });
  const wrap = (q: Pick<typeof lite, 'query' | 'exec'>): Client => ({
    async query(sql, params) {
      const r = await q.query<Row>(sql, params);
      return { rows: r.rows, changes: r.affectedRows ?? 0 };
    },
    async exec(sql) {
      await q.exec(sql);
    },
  });
  return {
    ...wrap(lite),
    begin: (fn) => lite.transaction((t) => fn(wrap(t as never))) as Promise<any>,
    async close() {
      await lite.close();
      unlock();
    },
  };
}

export interface DbOptions {
  /** postgres://… ; without it the embedded database is used. */
  databaseUrl?: string | undefined;
  /** Folder of the embedded database; none = in memory (tests). */
  pgliteDir?: string | undefined;
  onPool?: (pool: pg.Pool) => void;
}

export async function openDb(opts: DbOptions): Promise<DB> {
  if (opts.databaseUrl) return createDb(pgDriver(opts.databaseUrl, opts.onPool));
  if (process.env.VERCEL) throw new Error('DATABASE_URL is required on Vercel: there is no disk for the embedded database');
  return createDb(await pgliteDriver(opts.pgliteDir));
}

/** Runs fn in a transaction; nested calls become savepoints. */
export const tx = <T>(db: DB, fn: () => Promise<T>): Promise<T> => db.transaction(fn);

/**
 * Holds one user's notes until the transaction ends, so changes that first read and then
 * write (conflicts, quota) never interleave, and sync numbers become visible in order.
 */
export async function lockUser(db: DB, userId: string): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 FROM users WHERE id = ? FOR NO KEY UPDATE').get(userId));
}

/** Next change number of a user, used as the sync cursor (no reliance on clocks). */
export async function nextSeq(db: DB, userId: string): Promise<number> {
  const row = await db.prepare('UPDATE users SET sync_seq = sync_seq + 1 WHERE id = ? RETURNING sync_seq').get(userId);
  if (!row) throw new Error('user no longer exists');
  return Number(row.sync_seq);
}

export function nowIso(): string {
  return new Date().toISOString();
}
