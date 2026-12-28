import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, uuid } from './helpers.ts';
import { keyBetween } from '../../shared/position.ts';

test('notes CRUD, to-do items, progress and kind switching keep content', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const id = uuid();
    const created = await api('POST', '/notes', { id, title: 'ซื้อของ', body: 'นม\n- [x] ไข่\nขนมปัง' });
    assert.equal(created.status, 201);
    // resending the same create is harmless
    assert.equal((await api('POST', '/notes', { id, title: 'ซื้อของ' })).status, 201);
    assert.equal((await api('GET', '/notes')).body.notes.length, 1);

    await api('PATCH', `/notes/${id}`, { kind: 'todo' });
    let note = (await api('GET', `/notes/${id}`)).body;
    assert.equal(note.kind, 'todo');
    assert.equal(note.body, '');
    assert.deepEqual(note.items.map((i: any) => [i.text, i.done]), [['นม', false], ['ขนมปัง', false], ['ไข่', true]]);
    const list = (await api('GET', '/notes')).body.notes;
    assert.deepEqual(list[0].progress, { done: 1, total: 3 });

    await api('PATCH', `/notes/${id}`, { kind: 'note' });
    note = (await api('GET', `/notes/${id}`)).body;
    assert.equal(note.body, '- [ ] นม\n- [x] ไข่\n- [ ] ขนมปัง');
    await api('PATCH', `/notes/${id}`, { kind: 'todo' });
    note = (await api('GET', `/notes/${id}`)).body;
    assert.deepEqual(note.items.map((i: any) => [i.text, i.done]), [['นม', false], ['ขนมปัง', false], ['ไข่', true]]);

    const item = (await api('POST', `/notes/${id}/items`, { text: 'กาแฟ' })).body;
    assert.equal((await api('PATCH', `/items/${item.id}`, { done: true })).body.done, true);
    assert.ok((await api('GET', `/notes/${id}`)).body.items.find((i: any) => i.id === item.id).done_at);
    await api('DELETE', `/items/${item.id}`);
    assert.equal((await api('GET', `/notes/${id}`)).body.items.length, 3);

    // validation and size limits
    assert.equal((await api('POST', '/notes', { id: uuid(), body: 'x'.repeat(1_000_001) })).status, 400);
    assert.equal((await api('POST', '/notes', { id: uuid(), kind: 'weird' })).status, 400);
    assert.equal((await api('GET', '/notes/does-not-exist')).status, 404);
  } finally {
    await env.close();
  }
});

test('capture goes to the inbox, is idempotent, and moves to the top of All', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const existing = uuid();
    await api('POST', '/notes', { id: existing, body: 'old', position: keyBetween(null, null) });
    const id = uuid();
    await api('POST', '/capture', { id, text: 'จดเร็ว ๆ' });
    await api('POST', '/capture', { id, text: 'จดเร็ว ๆ' });
    const inbox = (await api('GET', '/notes?status=inbox')).body.notes;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].body, 'จดเร็ว ๆ');
    assert.equal((await api('POST', '/capture', { text: '   ' })).status, 400);

    const all = (await api('GET', '/notes?status=active')).body.notes;
    await api('PATCH', `/notes/${id}`, { status: 'active', position: keyBetween(null, all[0].position) });
    const after = (await api('GET', '/notes?status=active')).body.notes;
    assert.deepEqual(after.map((n: any) => n.id), [id, existing]);
  } finally {
    await env.close();
  }
});

test('drag order: move between neighbours updates one row and stays sorted', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const ids = [uuid(), uuid(), uuid()];
    let pos: string | null = null;
    for (const id of ids) {
      pos = keyBetween(pos, null);
      await api('POST', '/notes', { id, body: id, position: pos });
    }
    const seqBefore = (await api('GET', '/sync/pull?cursor=0')).body.cursor;
    await api('POST', `/notes/${ids[2]}/move`, { after_id: null, before_id: ids[0] });
    const order = (await api('GET', '/notes')).body.notes.map((n: any) => n.id);
    assert.deepEqual(order, [ids[2], ids[0], ids[1]]);
    const changes = (await api('GET', `/sync/pull?cursor=${seqBefore}`)).body;
    assert.equal(changes.notes.length, 1, 'only the moved note changed');
    // two devices dropping between the same neighbours never break ordering
    await api('POST', `/notes/${ids[0]}/move`, { after_id: ids[1], before_id: null });
    await api('POST', `/notes/${ids[2]}/move`, { after_id: ids[1], before_id: null });
    const order2 = (await api('GET', '/notes')).body.notes.map((n: any) => n.id);
    assert.equal(order2.length, 3);
    assert.equal(order2[0], ids[1]);
  } finally {
    await env.close();
  }
});

test('trash: delete, restore at the same place, purge, empty, and expiry after 30 days', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const a = uuid();
    const b = uuid();
    await api('POST', '/notes', { id: a, body: 'A', position: 'a0' });
    await api('POST', '/notes', { id: b, kind: 'todo', body: '', position: 'a1' });
    await api('POST', `/notes/${b}/items`, { text: 'item' });
    await api('DELETE', `/notes/${a}`);
    assert.equal((await api('GET', '/notes')).body.notes.length, 1);
    const trash = (await api('GET', '/trash')).body.notes;
    assert.equal(trash.length, 1);
    assert.ok(Date.parse(trash[0].purge_at) - Date.parse(trash[0].deleted_at) === 30 * 86_400_000);

    assert.equal((await api('POST', `/trash/${b}/restore`)).status, 409);
    await api('POST', `/trash/${a}/restore`);
    assert.deepEqual((await api('GET', '/notes')).body.notes.map((n: any) => n.position), ['a0', 'a1']);

    // purge requires the note to be in the trash
    assert.equal((await api('DELETE', `/trash/${a}`)).status, 409);
    await api('DELETE', `/notes/${a}`);
    assert.equal((await api('DELETE', `/trash/${a}`)).status, 200);
    assert.equal((await api('GET', `/notes/${a}`)).status, 404);

    // expiry: the scheduled job removes notes deleted more than 30 days ago, with their items
    await api('DELETE', `/notes/${b}`);
    await env.db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 86_400_000).toISOString(), b);
    await env.ctx.notes.purgeExpired();
    assert.equal((await api('GET', `/notes/${b}`)).status, 404);
    assert.equal((await env.db.prepare('SELECT COUNT(*) n FROM todo_items WHERE note_id = ?').get(b) as any).n, 0);
    const pulled = (await api('GET', '/sync/pull?cursor=0')).body;
    assert.ok(pulled.purged.some((p: any) => p.table === 'notes' && p.id === b));
    assert.ok(pulled.purged.some((p: any) => p.table === 'items'));

    const c = uuid();
    await api('POST', '/notes', { id: c, body: 'C' });
    await api('DELETE', `/notes/${c}`);
    assert.equal((await api('DELETE', '/trash')).body.purged, 1);
  } finally {
    await env.close();
  }
});

test('search: Thai without spaces, short queries, items, and trash excluded by default', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const a = uuid();
    await api('POST', '/notes', { id: a, title: 'บันทึก', body: 'วันนี้ไปซื้อกาแฟที่ร้านใหม่แถวบ้าน' });
    const t = uuid();
    await api('POST', '/notes', { id: t, kind: 'todo' });
    await api('POST', `/notes/${t}/items`, { text: 'โทรหาคุณหมอเรื่องนัดตรวจ' });
    const d = uuid();
    await api('POST', '/notes', { id: d, body: 'กาแฟเย็นในถังขยะ' });
    await api('DELETE', `/notes/${d}`);

    const r1 = (await api('GET', '/search?q=' + encodeURIComponent('ซื้อกาแฟ'))).body.results;
    assert.deepEqual(r1.map((r: any) => r.id), [a]);
    assert.match(r1[0].match, /ซื้อกาแฟ/);
    assert.deepEqual((await api('GET', '/search?q=' + encodeURIComponent('คุณหมอ'))).body.results.map((r: any) => r.id), [t]);
    assert.equal((await api('GET', '/search?q=' + encodeURIComponent('กา'))).body.results.length, 1);
    const withTrash = (await api('GET', '/search?include_trash=true&q=' + encodeURIComponent('กาแฟ'))).body.results;
    assert.equal(withTrash.length, 2);
    assert.equal((await api('GET', '/search?q=' + encodeURIComponent('COFFEE'))).body.results.length, 0);
    // edits are reflected in the index
    await api('PATCH', `/notes/${a}`, { body: 'ชาเขียว' });
    assert.equal((await api('GET', '/search?q=' + encodeURIComponent('ซื้อกาแฟ'))).body.results.length, 0);
  } finally {
    await env.close();
  }
});
