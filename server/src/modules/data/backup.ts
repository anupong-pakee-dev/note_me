import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type DB, type Row, nowIso, tx } from '../../db/index.ts';
import { TABLES, type Table, insertRows } from '../../db/bulk.ts';
import { MIGRATIONS, appliedMigrations } from '../../db/migrate.ts';
import type { Config } from '../../config.ts';

// Daily backups: every table as it was at one moment, in one compressed file that any
// PostgreSQL can take back (no pg_dump needed); optionally encrypted. Keeps 14 daily + 8 weekly, then run BACKUP_COMMAND to copy the folder
// off this machine (FR-8.4, FR-8.5).

const FORMAT = 'note_me.backup';
const MAGIC = Buffer.from('NOTEMEBK1');
const NAME_RE = /^notes-(\d{4}-\d{2}-\d{2})T(\d{6})Z\.json\.gz(\.enc)?$/;

export interface BackupFile {
  name: string;
  path: string;
  date: string;
  size: number;
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace(/^(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
}

function encrypt(data: Buffer, passphrase: string): Buffer {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', crypto.scryptSync(passphrase, salt, 32), iv);
  const enc = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), enc]);
}

/** The content of a backup file, decrypted when it is encrypted (also the SQLite backups of version 1.0). */
export function readBackup(file: string, passphrase?: string): Buffer {
  const buf = fs.readFileSync(file);
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) return buf;
  if (!passphrase) throw new Error('This backup is encrypted: set BACKUP_ENCRYPTION_KEY');
  let o = MAGIC.length;
  const salt = buf.subarray(o, (o += 16));
  const iv = buf.subarray(o, (o += 12));
  const tag = buf.subarray(o, (o += 16));
  const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(passphrase, salt, 32), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(o)), decipher.final()]);
}

interface Dump {
  migrations: string[];
  tables: Map<Table, Row[]>;
}

/** One JSON value per line: a header, then [table, row] for every row. */
async function dump(db: DB): Promise<{ data: Buffer; notes: number }> {
  return tx(db, async () => {
    await db.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const chunks = [JSON.stringify({ format: FORMAT, version: 1, created_at: nowIso(), migrations: await appliedMigrations(db) })];
    let notes = 0;
    for (const table of TABLES) {
      const rows = await db.prepare(`SELECT * FROM ${table}`).all();
      if (table === 'notes') notes = rows.length;
      for (const row of rows) chunks.push(JSON.stringify([table, row]));
    }
    chunks.push(JSON.stringify({ end: chunks.length - 1 }));
    return { data: gzipSync(Buffer.concat(chunks.map((c) => Buffer.from(c + '\n')))), notes };
  });
}

/** Reads a backup and checks that it is complete. */
function parse(data: Buffer): Dump {
  const lines = gunzipSync(data).toString('utf8').trimEnd().split('\n');
  const head = JSON.parse(lines[0]!) as { format?: string; migrations: string[] };
  if (head.format !== FORMAT) throw new Error('Not a note_me backup');
  const end = JSON.parse(lines.at(-1)!) as { end?: number };
  if (end.end !== lines.length - 2) throw new Error('The backup is incomplete');
  const tables = new Map<Table, Row[]>(TABLES.map((t) => [t, []]));
  for (const line of lines.slice(1, -1)) {
    const [table, row] = JSON.parse(line) as [Table, Row];
    const rows = tables.get(table);
    if (!rows) throw new Error(`Unknown table in the backup: ${table}`);
    rows.push(row);
  }
  return { migrations: head.migrations, tables };
}

export function listBackups(dir: string): BackupFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .map((name) => {
      const m = NAME_RE.exec(name)!;
      const p = path.join(dir, name);
      return { name, path: p, date: m[1]!, size: fs.statSync(p).size };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1)); // newest first
}

/** Which backups to keep: newest per day for `daily` days, then newest per ISO week for `weekly` weeks. */
export function selectToKeep(files: BackupFile[], daily: number, weekly: number): Set<string> {
  const keep = new Set<string>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  const weekOf = (date: string) => {
    const d = new Date(date + 'T00:00:00Z');
    const day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day);
    return d.toISOString().slice(0, 10);
  };
  for (const f of files) {
    if (days.has(f.date)) continue; // an older copy from a day already kept
    if (days.size < daily) {
      days.add(f.date);
      keep.add(f.name);
      continue;
    }
    const w = weekOf(f.date);
    if (!weeks.has(w) && weeks.size < weekly) {
      weeks.add(w);
      keep.add(f.name);
    }
  }
  return keep;
}

function runCommand(command: string, env: Record<string, string>): Promise<string> {
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const win = process.platform === 'win32';
  const args = win ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command];
  return new Promise((resolve, reject) => {
    execFile(shell, args, { env: { ...process.env, ...env }, timeout: 30 * 60_000, windowsVerbatimArguments: win }, (err, stdout, stderr) =>
      err ? reject(new Error(`BACKUP_COMMAND failed: ${stderr || err.message}`.slice(0, 500))) : resolve(stdout.slice(0, 500)),
    );
  });
}

async function writeBackup(db: DB, cfg: Config['backup'], name: string): Promise<{ file: string; notes: number }> {
  fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
  const { data, notes } = await dump(db);
  parse(data);
  const file = path.join(cfg.dir, name) + (cfg.encryptionKey ? '.enc' : '');
  fs.writeFileSync(file, cfg.encryptionKey ? encrypt(data, cfg.encryptionKey) : data, { mode: 0o600 });
  return { file, notes };
}

export async function runBackup(db: DB, cfg: Config['backup'], now = new Date()): Promise<string> {
  const { file, notes } = await writeBackup(db, cfg, `notes-${stamp(now)}.json.gz`);
  const all = listBackups(cfg.dir);
  const keep = selectToKeep(all, cfg.keepDaily, cfg.keepWeekly);
  keep.add(path.basename(file));
  let removed = 0;
  for (const f of all) {
    if (!keep.has(f.name)) {
      fs.rmSync(f.path);
      removed++;
    }
  }
  let offsite = 'offsite=not_configured';
  if (cfg.command) {
    await runCommand(cfg.command, { BACKUP_DIR: cfg.dir, BACKUP_FILE: file });
    offsite = 'offsite=ok';
  }
  return `file=${path.basename(file)} notes=${notes} removed=${removed} ${offsite}`;
}

/**
 * Replaces everything in the database with a backup, in one transaction. What was there
 * is first saved next to the backups as before-restore-<time>.
 */
export async function restoreBackup(db: DB, backupFile: string, cfg: Config['backup']): Promise<{ notes: number; previous: string | null }> {
  const backup = parse(readBackup(backupFile, cfg.encryptionKey));
  const unknown = backup.migrations.filter((id) => !MIGRATIONS.some((m) => m.id === id));
  if (unknown.length) throw new Error(`The backup is from a newer version of note_me (${unknown.join(', ')})`);
  const hasData = await db.prepare('SELECT 1 FROM users LIMIT 1').get();
  const previous = hasData ? (await writeBackup(db, cfg, `before-restore-${stamp(new Date())}.json.gz`)).file : null;
  await tx(db, async () => {
    await db.exec(`TRUNCATE ${TABLES.join(', ')}`);
    for (const [table, rows] of backup.tables) await insertRows(db, table, rows);
  });
  return { notes: backup.tables.get('notes')!.length, previous };
}
