import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync, strFromU8 } from 'fflate';
import { setup, login, uuid, EMAIL, PASSWORD } from './helpers.ts';
import { listBackups, restoreBackup, runBackup, selectToKeep } from '../src/modules/data/backup.ts';
import { importSqlite } from '../src/modules/data/importSqlite.ts';
import { hashPassword } from '../src/modules/auth/password.ts';
import { openDb } from '../src/db/index.ts';
import { rollback, migrate } from '../src/db/migrate.ts';

test('export JSON -> import on a fresh system gives the same data, order included', async () => {
  const src = await setup();
  const dst = await setup();
  try {
    const api = await login(src.app);
    const n1 = uuid();
    const n2 = uuid();
    await api('POST', '/notes', { id: n1, title: 'หนึ่ง', body: 'เนื้อหา 😀', position: 'a1', meta: { pinned: true } });
    await api('POST', '/notes', { id: n2, kind: 'todo', title: 'สอง', position: 'a0' });
    const it = (await api('POST', `/notes/${n2}/items`, { text: 'ทำ', done: true })).body;
    await api('POST', '/capture', { id: uuid(), text: 'inbox' });
    const trashed = uuid();
    await api('POST', '/notes', { id: trashed, body: 'ขยะ' });
    await api('DELETE', `/notes/${trashed}`);

    const exp = await api('GET', '/data/export?format=json');
    assert.match(String(exp.raw.headers['content-disposition']), /attachment/);
    const file = exp.body;
    assert.equal(file.notes.length, 4);

    const api2 = await login(dst.app);
    const imp = await api2('POST', '/data/import', file);
    assert.deepEqual(imp.body, { notes_added: 4, notes_skipped: 0, items_added: 1, items_skipped: 0 });
    const strip = (n: any) => ({ ...n, server_seq: 0, version: 0, items: n.items.map((i: any) => ({ ...i, server_seq: 0, version: 0 })) });
    const again = (await api2('GET', '/data/export?format=json')).body;
    assert.deepEqual(again.notes.map(strip), file.notes.map(strip));
    assert.deepEqual((await api2('GET', '/notes')).body.notes.map((n: any) => n.id), [n2, n1]);
    assert.equal((await api2('GET', `/notes/${n2}`)).body.items[0].id, it.id);

    // importing again adds nothing and overwrites nothing
    await api2('PATCH', `/notes/${n1}`, { body: 'แก้แล้ว' });
    const imp2 = await api2('POST', '/data/import', file);
    assert.equal(imp2.body.notes_added, 0);
    assert.equal(imp2.body.notes_skipped, 4);
    assert.equal((await api2('GET', `/notes/${n1}`)).body.body, 'แก้แล้ว');
    assert.equal((await api2('POST', '/data/import', { hello: 1 })).body.error.code, 'IMPORT_INVALID');
  } finally {
    await src.close();
    await dst.close();
  }
});

test('markdown export: one file per note, to-dos as checkboxes', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const t = uuid();
    await api('POST', '/notes', { id: t, kind: 'todo', title: 'รายการ' });
    await api('POST', `/notes/${t}/items`, { text: 'ข้อแรก' });
    await api('POST', `/notes/${t}/items`, { text: 'ข้อสอง', done: true });
    await api('POST', '/notes', { id: uuid(), title: 'รายการ', body: 'ซ้ำชื่อ' });
    const res = await env.app.inject({
      method: 'GET', url: '/api/v1/data/export?format=markdown',
      headers: { cookie: (await loginCookie(env)) },
    });
    assert.equal(res.headers['content-type'], 'application/zip');
    const files = unzipSync(new Uint8Array(res.rawPayload));
    assert.equal(Object.keys(files).length, 2);
    const md = Object.values(files).map((f) => strFromU8(f)).find((s) => s.includes('kind: todo'))!;
    assert.match(md, /# รายการ/);
    assert.match(md, /- \[ \] ข้อแรก\n- \[x\] ข้อสอง/);
  } finally {
    await env.close();
  }
});

async function loginCookie(env: Awaited<ReturnType<typeof setup>>): Promise<string> {
  const r = await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-requested-with': 'note-me' }, payload: { email: EMAIL, password: PASSWORD } });
  return `sid=${r.cookies.find((c) => c.name === 'sid')!.value}`;
}

test('backup (encrypted) -> restore on a clean machine works', async () => {
  const env = await setup({ env: { BACKUP_ENCRYPTION_KEY: 'test backup key' } });
  try {
    const api = await login(env.app);
    const id = uuid();
    await api('POST', '/notes', { id, title: 'สำรอง', body: 'ข้อมูลสำคัญ' });
    const detail = await runBackup(env.db, env.config.backup);
    assert.match(detail, /notes=1/);
    assert.match(detail, /offsite=not_configured/);
    const files = listBackups(env.config.backup.dir);
    assert.equal(files.length, 1);
    assert.ok(files[0]!.name.endsWith('.json.gz.enc'));
    assert.ok(!fs.readFileSync(files[0]!.path).includes(Buffer.from('ข้อมูลสำคัญ')), 'backup is encrypted');

    // a clean machine: an empty database, only the file and the key
    const clean = await openDb({});
    await migrate(clean);
    const cfg = { ...env.config.backup, dir: path.join(env.dir, 'clean') };
    await assert.rejects(restoreBackup(clean, files[0]!.path, { ...cfg, encryptionKey: undefined }), /encrypted/);
    await assert.rejects(restoreBackup(clean, files[0]!.path, { ...cfg, encryptionKey: 'wrong key' }));
    const r = await restoreBackup(clean, files[0]!.path, cfg);
    assert.deepEqual(r, { notes: 1, previous: null });
    assert.equal((await clean.prepare('SELECT body FROM notes WHERE id = ?').get(id))!.body, 'ข้อมูลสำคัญ');
    // ids the database hands out go on after the restored ones
    await clean.prepare("INSERT INTO audit_log (event, created_at) VALUES ('after', 'x')").run();

    // over existing data: that data is saved first, then replaced
    const second = await restoreBackup(clean, files[0]!.path, cfg);
    assert.ok(second.previous && fs.existsSync(second.previous));
    assert.equal(await clean.prepare("SELECT 1 FROM audit_log WHERE event = 'after'").get(), undefined);
    await clean.close();
  } finally {
    await env.close();
  }
});

test('backup command runs to copy backups off the machine', async () => {
  const env = await setup();
  try {
    const out = path.join(env.dir, 'offsite');
    fs.mkdirSync(out);
    const copy = process.platform === 'win32' ? `copy "%BACKUP_FILE%" "${out}"` : `cp "$BACKUP_FILE" "${out}"`;
    const detail = await runBackup(env.db, { ...env.config.backup, command: copy });
    assert.match(detail, /offsite=ok/);
    assert.equal(fs.readdirSync(out).length, 1);
  } finally {
    await env.close();
  }
});

test('retention keeps 14 daily and 8 weekly backups', () => {
  const files = [];
  for (let i = 0; i < 120; i++) {
    const d = new Date(Date.UTC(2026, 11, 10) - i * 86_400_000).toISOString().slice(0, 10);
    files.push({ name: `notes-${d}T200000Z.json.gz`, path: '', date: d, size: 1 });
  }
  const keep = selectToKeep(files, 14, 8);
  assert.equal(keep.size, 22);
  for (let i = 0; i < 14; i++) assert.ok(keep.has(files[i]!.name));
});

test('migrations are reversible', async () => {
  const env = await setup({ user: false });
  try {
    const has = async (table: string) => (await env.db.prepare('SELECT to_regclass(?) t').get(table))!.t !== null;
    assert.ok(await has('notes'));
    assert.deepEqual(await migrate(env.db), [], 'nothing left to do');
    assert.deepEqual(await rollback(env.db, 2), ['002_locale_ja', '001_init']);
    assert.ok(!(await has('notes')));
    assert.deepEqual(await migrate(env.db), ['001_init', '002_locale_ja']);
    assert.ok(await has('notes'));
  } finally {
    await env.close();
  }
});

test('a SQLite file of version 1.0 moves over: accounts, passwords, order and sync position', async () => {
  const env = await setup({ user: false });
  try {
    const file = path.join(env.dir, 'old.db');
    const old = new DatabaseSync(file);
    const now = new Date().toISOString();
    old.exec(`
      CREATE TABLE schema_migrations (id TEXT, applied_at TEXT);
      INSERT INTO schema_migrations VALUES ('001_init', ''), ('002_multi_user', ''), ('003_sso', '');
      CREATE TABLE sync_counter (id INTEGER, seq INTEGER);
      INSERT INTO sync_counter VALUES (1, 41);
      CREATE TABLE users (id TEXT, email TEXT, email_verified_at TEXT, password_hash TEXT, display_name TEXT, status TEXT, locale TEXT, settings TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE notes (id TEXT, user_id TEXT, kind TEXT, title TEXT, body TEXT, status TEXT, position TEXT, meta TEXT, version INTEGER, server_seq INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE todo_items (id TEXT, user_id TEXT, note_id TEXT, text TEXT, done INTEGER, done_at TEXT, position TEXT, version INTEGER, server_seq INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE tombstones (tbl TEXT, id TEXT, user_id TEXT, server_seq INTEGER, purged_at TEXT);
      CREATE TABLE applied_mutations (user_id TEXT, mid TEXT, result TEXT, applied_at TEXT);
      CREATE TABLE invites (code_hash TEXT, created_at TEXT, expires_at TEXT, used_at TEXT, used_by TEXT);
    `);
    old.prepare("INSERT INTO users VALUES ('user-1', ?, ?, ?, 'ฉัน', 'active', 'th', '{\"a\":1}', ?, ?)").run(EMAIL, now, await hashPassword(PASSWORD), now, now);
    const note = old.prepare("INSERT INTO notes VALUES (?, 'user-1', 'todo', ?, ?, 'active', ?, '{}', 3, 40, ?, ?, NULL)");
    note.run('note-0001', 'หนึ่ง', "it's \\ \"quoted\"\n?1 \0 😀", 'a1', now, now);
    note.run('note-0002', 'สอง', '', 'Zz', now, now);
    old.prepare("INSERT INTO todo_items VALUES ('item-0001', 'user-1', 'note-0001', 'ทำ', 1, ?, 'a0', 1, 41, ?, ?, NULL)").run(now, now, now);
    old.close();

    assert.deepEqual(await importSqlite(env.db, file), { users: 1, notes: 2, items: 1 });
    const api = await login(env.app); // the old password works
    const list = (await api('GET', '/notes')).body.notes;
    assert.deepEqual(list.map((n: any) => n.id), ['note-0002', 'note-0001'], 'byte order, like the browser');
    assert.equal(list[1].body, "it's \\ \"quoted\"\n?1  😀");
    assert.deepEqual(list[1].progress, { done: 1, total: 1 });
    // a device that had synced everything gets only what is new
    assert.equal((await api('GET', '/sync/pull?cursor=41')).body.notes.length, 0);
    await api('POST', '/notes', { title: 'new' });
    assert.equal((await api('GET', '/sync/pull?cursor=41')).body.notes.length, 1);
    await assert.rejects(importSqlite(env.db, file), /already has accounts/);
  } finally {
    await env.close();
  }
});
