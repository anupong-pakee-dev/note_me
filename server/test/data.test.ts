import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { setup, login, uuid, EMAIL, PASSWORD } from './helpers.ts';
import { listBackups, restoreBackup, runBackup, selectToKeep } from '../src/modules/data/backup.ts';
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
    assert.ok(files[0]!.name.endsWith('.db.enc'));
    assert.ok(!fs.readFileSync(files[0]!.path).includes(Buffer.from('ข้อมูลสำคัญ')), 'backup is encrypted');

    const cleanDb = path.join(env.dir, 'clean', 'restored.db');
    assert.throws(() => restoreBackup(files[0]!.path, cleanDb), /encrypted/);
    assert.throws(() => restoreBackup(files[0]!.path, cleanDb, 'wrong key'));
    const r = restoreBackup(files[0]!.path, cleanDb, 'test backup key');
    assert.equal(r.notes, 1);
    const db = openDb(cleanDb);
    assert.equal((db.prepare('SELECT body FROM notes WHERE id = ?').get(id) as any).body, 'ข้อมูลสำคัญ');
    db.close();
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
    files.push({ name: `notes-${d}T200000Z.db`, path: '', date: d, size: 1 });
  }
  const keep = selectToKeep(files, 14, 8);
  assert.equal(keep.size, 22);
  for (let i = 0; i < 14; i++) assert.ok(keep.has(files[i]!.name));
});

test('migrations are reversible', async () => {
  const env = await setup({ user: false });
  try {
    const cols = (t: string) => (env.db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name);
    rollback(env.db, 1); // single sign-on off
    assert.ok(!cols('sessions').includes('client_id'));
    assert.equal(env.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'sso_codes'").get()!.n, 0);
    rollback(env.db, 1); // multi-user -> single user
    assert.ok(!cols('notes').includes('user_id'));
    rollback(env.db, 1);
    assert.equal(env.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'notes'").get()!.n, 0);
    migrate(env.db);
    assert.ok(cols('notes').includes('user_id'));
    assert.ok(cols('sessions').includes('client_id'));
  } finally {
    await env.close();
  }
});

test('upgrade from the single-user version keeps the data under one account', async () => {
  const env = await setup({ user: false });
  try {
    rollback(env.db, 2); // back to the single-user schema
    const now = new Date().toISOString();
    env.db.prepare("INSERT INTO users (id, password_hash, locale, settings, created_at, updated_at) VALUES (1, 'h', 'en', '{}', ?, ?)").run(now, now);
    env.db.prepare("INSERT INTO notes (id, title, body, position, server_seq, created_at, updated_at) VALUES ('note-0001', 'old', 'ข้อมูลเดิม', 'a0', 1, ?, ?)").run(now, now);
    env.db.prepare("INSERT INTO todo_items (id, note_id, text, position, server_seq, created_at, updated_at) VALUES ('item-0001', 'note-0001', 'x', 'a0', 2, ?, ?)").run(now, now);
    migrate(env.db);
    const u = env.db.prepare('SELECT * FROM users').all() as any[];
    assert.equal(u.length, 1);
    assert.equal(u[0].email, 'owner@note-me.invalid');
    assert.equal(u[0].locale, 'en');
    assert.ok(u[0].email_verified_at);
    assert.equal((env.db.prepare('SELECT user_id FROM notes').get() as any).user_id, u[0].id);
    assert.equal((env.db.prepare('SELECT user_id FROM todo_items').get() as any).user_id, u[0].id);
    assert.equal(env.ctx.notes.forUser(u[0].id).getNote('note-0001').items.length, 1);
    // a second account makes rolling back impossible (it would lose data)
    await env.ctx.auth.adminCreateUser('second@example.com', PASSWORD);
    assert.throws(() => rollback(env.db, 2), /more than one account/);
  } finally {
    await env.close();
  }
});
