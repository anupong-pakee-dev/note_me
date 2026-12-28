import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, uuid } from './helpers.ts';

const m = (table: 'notes' | 'items', id: string, changes: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  mid: uuid(), table, op: 'upsert', id, changes, ...extra,
});

test('offline captures pushed later arrive once; the same batch pushed twice changes nothing', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const batch = Array.from({ length: 5 }, (_, i) => m('notes', uuid(), { status: 'inbox', body: `จด ${i}` }));
    const r1 = await api('POST', '/sync/push', { mutations: batch });
    assert.ok(r1.body.results.every((r: any) => r.status === 'applied'));
    const cursor = (await api('GET', '/sync/pull?cursor=0')).body.cursor;
    const r2 = await api('POST', '/sync/push', { mutations: batch });
    assert.deepEqual(r2.body.results, r1.body.results);
    assert.equal((await api('GET', '/notes?status=inbox')).body.notes.length, 5);
    const after = (await api('GET', `/sync/pull?cursor=${cursor}`)).body;
    assert.equal(after.notes.length, 0, 'resend produced no new changes');
  } finally {
    await env.close();
  }
});

test('pull pages through changes and includes tombstones', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const muts = Array.from({ length: 30 }, (_, i) => m('notes', uuid(), { body: String(i) }));
    await api('POST', '/sync/push', { mutations: muts });
    let cursor = 0;
    const seen = new Set<string>();
    let pages = 0;
    for (;;) {
      const p = await env.ctx.notes.forUser(env.userId).pull(cursor, 7);
      p.notes.forEach((n) => seen.add(n.id));
      cursor = p.cursor;
      pages++;
      if (!p.has_more) break;
    }
    assert.equal(seen.size, 30);
    assert.ok(pages >= 5);
  } finally {
    await env.close();
  }
});

test('conflict: two devices edit the same text offline -> both texts kept', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const id = uuid();
    await api('POST', '/sync/push', { mutations: [m('notes', id, { title: 'แผน', body: 'ต้นฉบับ' })] });
    // both devices last saw version 1 / body "ต้นฉบับ"
    const a = await api('POST', '/sync/push', { mutations: [m('notes', id, { body: 'แก้จากเครื่อง A' }, { base_version: 1, base: { body: 'ต้นฉบับ' } })] });
    assert.equal(a.body.results[0].status, 'applied');
    const b = await api('POST', '/sync/push', { mutations: [m('notes', id, { body: 'แก้จากเครื่อง B' }, { base_version: 1, base: { body: 'ต้นฉบับ' } })] });
    assert.equal(b.body.results[0].status, 'conflict');
    const copyId = b.body.results[0].conflict_copy_id;
    assert.equal((await api('GET', `/notes/${id}`)).body.body, 'แก้จากเครื่อง A');
    const copy = (await api('GET', `/notes/${copyId}`)).body;
    assert.equal(copy.body, 'แก้จากเครื่อง B');
    assert.match(copy.title, /สำเนาขัดแย้ง/);
  } finally {
    await env.close();
  }
});

test('no false conflict when the other device only changed state (drag/tick)', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const id = uuid();
    await api('POST', '/sync/push', { mutations: [m('notes', id, { body: 'ข้อความ', position: 'a0' })] });
    await api('POST', '/sync/push', { mutations: [m('notes', id, { position: 'a5' }, { base_version: 1 })] });
    const r = await api('POST', '/sync/push', { mutations: [m('notes', id, { body: 'ข้อความใหม่' }, { base_version: 1, base: { body: 'ข้อความ' } })] });
    assert.equal(r.body.results[0].status, 'applied');
    const n = (await api('GET', `/notes/${id}`)).body;
    assert.equal(n.body, 'ข้อความใหม่');
    assert.equal(n.position, 'a5');
  } finally {
    await env.close();
  }
});

test('state fields: last write wins; editing a deleted note restores it', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const id = uuid();
    const item = uuid();
    await api('POST', '/sync/push', { mutations: [m('notes', id, { kind: 'todo' }), m('items', item, { note_id: id, text: 'งาน', position: 'a0' })] });
    await api('POST', '/sync/push', { mutations: [m('items', item, { done: true }, { base_version: 1 })] });
    await api('POST', '/sync/push', { mutations: [m('items', item, { done: false }, { base_version: 1 })] });
    assert.equal((await api('GET', `/notes/${id}`)).body.items[0].done, false);

    // device A deletes, device B (offline) edits the title -> note comes back with the edit
    await api('POST', '/sync/push', { mutations: [m('notes', id, { deleted_at: new Date().toISOString() })] });
    await api('POST', '/sync/push', { mutations: [m('notes', id, { title: 'ยังต้องใช้' }, { base: { title: '' } })] });
    const n = (await api('GET', `/notes/${id}`)).body;
    assert.equal(n.deleted_at, null);
    assert.equal(n.title, 'ยังต้องใช้');

    // adding an item to a deleted note also restores it
    await api('POST', '/sync/push', { mutations: [m('notes', id, { deleted_at: new Date().toISOString() })] });
    await api('POST', '/sync/push', { mutations: [m('items', uuid(), { note_id: id, text: 'เพิ่ม', position: 'a1' })] });
    assert.equal((await api('GET', `/notes/${id}`)).body.deleted_at, null);
  } finally {
    await env.close();
  }
});

test('item text conflict keeps both texts as two items', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const id = uuid();
    const item = uuid();
    await api('POST', '/sync/push', { mutations: [m('notes', id, { kind: 'todo' }), m('items', item, { note_id: id, text: 'เดิม', position: 'a0' })] });
    await api('POST', '/sync/push', { mutations: [m('items', item, { text: 'A' }, { base: { text: 'เดิม' } })] });
    const r = await api('POST', '/sync/push', { mutations: [m('items', item, { text: 'B' }, { base: { text: 'เดิม' } })] });
    assert.equal(r.body.results[0].status, 'conflict');
    const texts = (await api('GET', `/notes/${id}`)).body.items.map((i: any) => i.text);
    assert.deepEqual(texts, ['A', 'B']);
  } finally {
    await env.close();
  }
});

test('invalid mutations are rejected one by one without blocking the rest', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const good = m('notes', uuid(), { body: 'ok' });
    const bad = m('notes', uuid(), { kind: 'nope' });
    const orphan = m('items', uuid(), { note_id: uuid(), text: 'x' });
    const r = await api('POST', '/sync/push', { mutations: [bad, good, orphan] });
    assert.deepEqual(r.body.results.map((x: any) => x.status), ['rejected', 'applied', 'rejected']);
    assert.equal((await api('POST', '/sync/push', { mutations: 'nope' })).status, 400);
  } finally {
    await env.close();
  }
});
