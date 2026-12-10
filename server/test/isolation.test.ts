import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { setup, login, newUser, uuid, EMAIL, PASSWORD } from './helpers.ts';

// Section 12: user A can never read, change, find, sync or export user B's data.

test('IDOR: every endpoint treats another user\'s data as missing (404) and leaves it unchanged', async () => {
  const env = await setup();
  try {
    const a = await login(env.app);
    const { api: b } = await newUser(env, 'b@example.com');

    // B's data: a note, a to-do with an item, a trashed note
    const noteId = uuid();
    await b('POST', '/notes', { id: noteId, title: 'B secret', body: 'มะม่วงของบี' });
    const todo = (await b('POST', '/notes', { kind: 'todo', title: 'B list' })).body;
    const item = (await b('POST', `/notes/${todo.id}/items`, { text: 'B item' })).body;
    const trashed = (await b('POST', '/notes', { title: 'B trash' })).body;
    await b('DELETE', `/notes/${trashed.id}`);
    const before = JSON.stringify(env.db.prepare('SELECT * FROM notes ORDER BY id').all()) + JSON.stringify(env.db.prepare('SELECT * FROM todo_items ORDER BY id').all());

    const attempts: [string, string, unknown?][] = [
      ['GET', `/notes/${noteId}`],
      ['PATCH', `/notes/${noteId}`, { title: 'hacked' }],
      ['PATCH', `/notes/${noteId}`, { kind: 'todo' }],
      ['POST', `/notes/${noteId}/move`, { after_id: null, before_id: null }],
      ['DELETE', `/notes/${noteId}`],
      ['POST', `/notes/${todo.id}/items`, { text: 'injected' }],
      ['PATCH', `/items/${item.id}`, { text: 'hacked', done: true }],
      ['POST', `/items/${item.id}/move`, { after_id: null, before_id: null }],
      ['DELETE', `/items/${item.id}`],
      ['POST', `/trash/${trashed.id}/restore`],
      ['DELETE', `/trash/${trashed.id}`],
    ];
    for (const [method, url, payload] of attempts) {
      const r = await a(method, url, payload);
      assert.equal(r.status, 404, `${method} ${url} -> ${r.status}`);
    }

    // creating with B's id (REST, capture) is refused too, never overwriting
    assert.equal((await a('POST', '/notes', { id: noteId, title: 'mine now' })).status, 404);
    assert.equal((await a('POST', '/capture', { id: noteId, text: 'mine now' })).status, 404);
    // moving a note of A next to B's notes does not use B's positions
    const mine = (await a('POST', '/notes', { title: 'A note' })).body;
    assert.equal((await a('POST', `/notes/${mine.id}/move`, { after_id: noteId, before_id: null })).status, 400);

    // lists, trash, search, export
    assert.equal((await a('GET', '/notes')).body.notes.some((n: any) => n.id !== mine.id), false);
    assert.equal((await a('GET', '/trash')).body.notes.length, 0);
    assert.equal((await a('DELETE', '/trash')).body.purged, 0);
    assert.equal((await a('GET', '/search?q=' + encodeURIComponent('มะม่วง'))).body.results.length, 0);
    assert.equal((await a('GET', '/search?q=B')).body.results.length, 0);
    assert.equal((await a('GET', '/search?q=secret&include_trash=true')).body.results.length, 0);
    const exp = (await a('GET', '/data/export')).body;
    assert.deepEqual(exp.notes.map((n: any) => n.id), [mine.id]);
    const zip = unzipSync(new Uint8Array((await a('GET', '/data/export?format=markdown')).raw.rawPayload));
    assert.ok(!Object.values(zip).some((f) => strFromU8(f).includes('B secret')));

    // sync: pull shows nothing of B; push on B's ids is rejected
    const pull = (await a('GET', '/sync/pull?cursor=0')).body;
    assert.deepEqual(pull.notes.map((n: any) => n.id), [mine.id]);
    assert.equal(pull.items.length, 0);
    const push = await a('POST', '/sync/push', {
      mutations: [
        { mid: uuid(), table: 'notes', op: 'upsert', id: noteId, changes: { title: 'hacked', body: 'x' } },
        { mid: uuid(), table: 'notes', op: 'upsert', id: trashed.id, changes: { deleted_at: null } },
        { mid: uuid(), table: 'items', op: 'upsert', id: item.id, changes: { text: 'hacked' } },
        { mid: uuid(), table: 'items', op: 'upsert', id: uuid(), changes: { note_id: todo.id, text: 'injected' } },
        { mid: uuid(), table: 'notes', op: 'purge', id: trashed.id },
        { mid: uuid(), table: 'items', op: 'purge', id: item.id },
      ],
    });
    assert.deepEqual(push.body.results.slice(0, 4).map((r: any) => r.status), ['rejected', 'rejected', 'rejected', 'rejected']);

    const after = JSON.stringify(env.db.prepare("SELECT * FROM notes WHERE id != ? ORDER BY id").all(mine.id)) + JSON.stringify(env.db.prepare('SELECT * FROM todo_items ORDER BY id').all());
    assert.equal(after, before, "B's rows are unchanged");
    // B still sees all of it, and no tombstone of B's rows reaches A
    assert.equal((await b('GET', `/notes/${noteId}`)).body.title, 'B secret');
    assert.equal((await b('GET', '/trash')).body.notes.length, 1);
    assert.equal((await a('GET', '/sync/pull?cursor=0')).body.purged.length, 0);
  } finally {
    await env.close();
  }
});

test('sessions of another user cannot be listed or revoked', async () => {
  const env = await setup();
  try {
    const a = await login(env.app);
    const { api: b } = await newUser(env, 'b@example.com');
    const bSession = (await b('GET', '/account/sessions')).body.sessions[0];
    assert.equal((await a('GET', '/account/sessions')).body.sessions.length, 1);
    assert.equal((await a('DELETE', `/account/sessions/${bSession.id}`)).status, 404);
    await a('DELETE', '/account/sessions'); // "sign out other devices" only touches A
    assert.equal((await b('GET', '/account/me')).status, 200);
  } finally {
    await env.close();
  }
});

test('import: ids of another user get new ids; imported data belongs to the importer', async () => {
  const env = await setup();
  try {
    const a = await login(env.app);
    const { api: b } = await newUser(env, 'b@example.com');
    const bNote = (await b('POST', '/notes', { title: 'B original', kind: 'todo' })).body;
    const bItem = (await b('POST', `/notes/${bNote.id}/items`, { text: 'B item' })).body;

    const file = {
      format: 'note_me.export', version: 1, exported_at: new Date().toISOString(),
      notes: [{ ...bNote, title: 'A copy', items: [{ ...bItem, text: 'A item' }] }],
    };
    const r = await a('POST', '/data/import', file);
    assert.equal(r.body.notes_added, 1);
    assert.equal(r.body.items_added, 1);
    const aNotes = (await a('GET', '/notes')).body.notes;
    assert.equal(aNotes.length, 1);
    assert.notEqual(aNotes[0].id, bNote.id);
    assert.equal(aNotes[0].title, 'A copy');
    assert.deepEqual((await a('GET', `/notes/${aNotes[0].id}`)).body.items.map((i: any) => i.text), ['A item']);
    assert.equal((await b('GET', `/notes/${bNote.id}`)).body.title, 'B original');
    assert.deepEqual((await b('GET', `/notes/${bNote.id}`)).body.items.map((i: any) => i.text), ['B item']);
    // importing again skips A's own ids only
    const again = await a('POST', '/data/import', { ...file, notes: [{ ...aNotes[0], items: [] }] });
    assert.equal(again.body.notes_skipped, 1);
  } finally {
    await env.close();
  }
});

test('delete account: all of the user\'s data goes, other users are untouched', async () => {
  const env = await setup();
  try {
    const a = await login(env.app);
    const { api: b, id: bId } = await newUser(env, 'b@example.com');
    for (const api of [a, b]) {
      const n = (await api('POST', '/notes', { kind: 'todo', title: 'list' })).body;
      await api('POST', `/notes/${n.id}/items`, { text: 'x' });
      await api('POST', '/capture', { text: 'quick' });
      const t = (await api('POST', '/notes', { title: 'gone' })).body;
      await api('DELETE', `/notes/${t.id}`);
      await api('DELETE', `/trash/${t.id}`);
    }
    assert.equal((await b('DELETE', '/account', { password: 'wrong' })).body.error.code, 'PASSWORD_WRONG_CURRENT');
    assert.equal((await b('DELETE', '/account', { password: PASSWORD })).status, 200);
    assert.equal((await b('GET', '/account/me')).status, 401);
    for (const table of ['users', 'notes', 'todo_items', 'sessions', 'tombstones', 'applied_mutations', 'email_tokens']) {
      const col = table === 'users' ? 'id' : 'user_id';
      assert.equal(Number((env.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${col} = ?`).get(bId) as any).n), 0, table);
    }
    assert.equal(Number((env.db.prepare('SELECT COUNT(*) n FROM notes_fts WHERE user_id = ?').get(bId) as any).n), 0);
    assert.equal((await env.lastMail('b@example.com'))?.template, 'account_deleted');
    // A keeps everything
    assert.equal((await a('GET', '/notes')).body.notes.length, 1);
    assert.equal((await a('GET', '/notes?status=inbox')).body.notes.length, 1);
    assert.equal((await a('GET', '/search?q=quick')).body.results.length, 1);
    // the e-mail can be used again
    await env.ctx.auth.adminCreateUser('b@example.com', PASSWORD);
    assert.notEqual(EMAIL, 'b@example.com');
  } finally {
    await env.close();
  }
});

test('quota per user: notes and bytes', async () => {
  const env = await setup({ env: { QUOTA_NOTES: '3', QUOTA_MB: '0.001' } }); // ~1 KB
  try {
    const a = await login(env.app);
    const { api: b } = await newUser(env, 'b@example.com');
    for (let i = 0; i < 3; i++) assert.equal((await a('POST', '/capture', { text: `n${i}` })).status, 201);
    const full = await a('POST', '/capture', { text: 'one too many' });
    assert.equal(full.status, 403);
    assert.equal(full.body.error.code, 'QUOTA_EXCEEDED');
    // B has its own quota
    assert.equal((await b('POST', '/capture', { text: 'fine' })).status, 201);
    assert.equal((await b('POST', '/notes', { body: 'x'.repeat(2000) })).body.error.code, 'QUOTA_EXCEEDED');
  } finally {
    await env.close();
  }
});
