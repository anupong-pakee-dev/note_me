import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, login, anon, newUser, uuid, EMAIL, PASSWORD, type TestEnv } from './helpers.ts';

const CLIENT_ID = 'budget';
const SECRET = 'x'.repeat(40);
const REDIRECT = 'https://budget.test/api/v1/auth/sso/callback';
const SSO_ENV = { SSO_CLIENT_ID: CLIENT_ID, SSO_CLIENT_SECRET: SECRET, SSO_CLIENT_NAME: 'Budget', SSO_REDIRECT_URIS: REDIRECT };

const verifier = () => crypto.randomBytes(32).toString('base64url');
const challengeOf = (v: string) => crypto.createHash('sha256').update(v).digest('base64url');

async function authorize(api: Awaited<ReturnType<typeof login>>, v: string, extra: Record<string, unknown> = {}) {
  return api('POST', '/sso/authorize', {
    client_id: CLIENT_ID, redirect_uri: REDIRECT, state: 'state-0123456789abcdef',
    code_challenge: challengeOf(v), code_challenge_method: 'S256', ...extra,
  });
}

/** Runs steps 1–3 and returns the app's session id. */
async function signInClient(env: TestEnv, api: Awaited<ReturnType<typeof login>>) {
  const v = verifier();
  const a = await authorize(api, v);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const code = new URL(a.body.redirect).searchParams.get('code');
  const t = await anon(env.app, 'POST', '/sso/token', { client_id: CLIENT_ID, client_secret: SECRET, code, redirect_uri: REDIRECT, code_verifier: v });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return t.body as { session_id: string; user: { id: string; email: string } };
}

test('SSO is off unless configured', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    assert.equal((await authorize(api, verifier())).status, 404);
    assert.equal((await anon(env.app, 'POST', '/sso/token', {})).status, 404);
    assert.equal((await anon(env.app, 'GET', '/auth/config')).body.linked_app, null);
  } finally {
    await env.close();
  }
});

test('authorize needs a signed-in note_me session and a registered client + return address', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const r = await anon(env.app, 'POST', '/sso/authorize', { client_id: CLIENT_ID });
    assert.equal(r.status, 401);
    const api = await login(env.app);
    assert.equal((await authorize(api, verifier(), { client_id: 'evil' })).body.error.code, 'SSO_CLIENT_INVALID');
    assert.equal((await authorize(api, verifier(), { redirect_uri: 'https://evil.test/cb' })).body.error.code, 'SSO_REDIRECT_INVALID');
    assert.equal((await authorize(api, verifier(), { code_challenge_method: 'plain' })).body.error.code, 'VALIDATION_FAILED');
    assert.equal((await authorize(api, verifier(), { state: 'short' })).body.error.code, 'VALIDATION_FAILED');

    const ok = await authorize(api, verifier());
    const url = new URL(ok.body.redirect);
    assert.equal(url.origin + url.pathname, REDIRECT);
    assert.equal(url.searchParams.get('state'), 'state-0123456789abcdef');
    assert.equal(ok.body.client_name, 'Budget');

    const cfg = await anon(env.app, 'GET', '/auth/config');
    assert.deepEqual(cfg.body.linked_app, { name: 'Budget', url: 'https://budget.test/' });
  } finally {
    await env.close();
  }
});

test('code exchange: secret, PKCE verifier, return address and single use are all enforced', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const v = verifier();
    const code = new URL((await authorize(api, v)).body.redirect).searchParams.get('code');
    const body = { client_id: CLIENT_ID, client_secret: SECRET, code, redirect_uri: REDIRECT, code_verifier: v };

    assert.equal((await anon(env.app, 'POST', '/sso/token', { ...body, client_secret: 'y'.repeat(40) })).status, 401);
    // A rejected secret does not use up the code; a wrong verifier does.
    const wrongVerifier = await anon(env.app, 'POST', '/sso/token', { ...body, code_verifier: verifier() });
    assert.equal(wrongVerifier.body.error.code, 'SSO_CODE_INVALID');
    assert.equal((await anon(env.app, 'POST', '/sso/token', body)).body.error.code, 'SSO_CODE_INVALID', 'a code is good for one try only');

    // Fresh code, wrong return address
    const v2 = verifier();
    const code2 = new URL((await authorize(api, v2)).body.redirect).searchParams.get('code');
    const r = await anon(env.app, 'POST', '/sso/token', { ...body, code: code2, code_verifier: v2, redirect_uri: 'https://budget.test/other' });
    assert.equal(r.body.error.code, 'SSO_CODE_INVALID');

    // Expired code
    const v3 = verifier();
    const code3 = new URL((await authorize(api, v3)).body.redirect).searchParams.get('code');
    await env.db.prepare('UPDATE sso_codes SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await anon(env.app, 'POST', '/sso/token', { ...body, code: code3, code_verifier: v3 })).body.error.code, 'SSO_CODE_INVALID');
  } finally {
    await env.close();
  }
});

test("the app's own sign-in page: password checked here, same account, throttled by the person's address", async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const signIn = (extra: Record<string, unknown> = {}) =>
      anon(env.app, 'POST', '/sso/login', {
        client_id: CLIENT_ID, client_secret: SECRET, email: EMAIL, password: PASSWORD, ip: '203.0.113.7',
        user_agent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36', ...extra,
      });

    // Without the secret nothing is checked, not even the password.
    const noSecret = await signIn({ client_secret: 'y'.repeat(40) });
    assert.equal(noSecret.status, 401);
    assert.equal(noSecret.body.error.code, 'SSO_CLIENT_INVALID');

    const ok = await signIn();
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.user.id, env.userId);
    const api = await login(env.app);
    const devices = (await api('GET', '/account/sessions')).body.sessions as { id: string; device_label: string }[];
    assert.equal(devices.find((d) => d.id === ok.body.session_id)?.device_label, 'Budget · Chrome · Windows');

    assert.equal((await signIn({ password: 'wrong password' })).body.error.code, 'AUTH_INVALID_CREDENTIALS');
    const tried = await env.db.prepare("SELECT ip FROM auth_attempts WHERE kind = 'login' AND success = 0").all();
    assert.deepEqual(tried.map((r) => r.ip), ['203.0.113.7']);

    let last = await signIn({ password: 'wrong password' });
    for (let i = 0; i < 30 && last.status !== 429; i++) last = await signIn({ password: 'wrong password' });
    assert.equal(last.body.error.code, 'AUTH_RATE_LIMITED');
    assert.equal((await signIn()).status, 429, 'guessing here also slows the right password down');
  } finally {
    await env.close();
  }
});

test('opening note_me from the app: signed in as the same person, once, only in the browser that asked', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const app = await signInClient(env, await login(env.app));
    const handoff = (v: string, extra: Record<string, unknown> = {}) =>
      anon(env.app, 'POST', '/sso/handoff', { client_id: CLIENT_ID, client_secret: SECRET, session_id: app.session_id, code_challenge: challengeOf(v), ...extra });
    const enter = (code: string, v: string) =>
      env.app.inject({ method: 'POST', url: '/api/v1/sso/enter', headers: { 'x-requested-with': 'note-me' }, payload: { code, code_verifier: v } });

    const v = verifier();
    const { code } = (await handoff(v)).body;
    const ok = await enter(code, v);
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().user.id, env.userId);
    const sid = ok.cookies.find((c) => c.name === 'sid')!;
    assert.equal(sid.httpOnly, true);
    const me = await env.app.inject({ method: 'GET', url: '/api/v1/account/me', cookies: { sid: sid.value } });
    assert.equal(me.json().email, EMAIL);

    const refused = async (c: string, ver: string) => {
      const r = await enter(c, ver);
      assert.equal(r.json().error.code, 'SSO_CODE_INVALID');
      assert.equal(r.cookies.length, 0);
    };
    await refused(code, v); // used
    await refused((await handoff(v)).body.code, verifier()); // another browser's
    const late = (await handoff(v)).body.code;
    await env.db.prepare('UPDATE sso_codes SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
    await refused(late, v);

    // Codes for the two directions are not interchangeable.
    const a = await authorize(await login(env.app), v);
    await refused(new URL(a.body.redirect).searchParams.get('code')!, v);
    const wrongWay = await anon(env.app, 'POST', '/sso/token', {
      client_id: CLIENT_ID, client_secret: SECRET, code: (await handoff(v)).body.code, redirect_uri: 'note_me:enter', code_verifier: v,
    });
    assert.equal(wrongWay.body.error.code, 'SSO_CODE_INVALID');

    assert.equal((await handoff(v, { client_secret: 'y'.repeat(40) })).status, 401);
    assert.equal((await handoff(v, { code_challenge: 'short' })).status, 400);
    await anon(env.app, 'POST', '/sso/revoke', { client_id: CLIENT_ID, client_secret: SECRET, session_id: app.session_id });
    assert.equal((await handoff(v)).status, 401, 'signed out of the app: no way in');
  } finally {
    await env.close();
  }
});

test('the app gets its own session: listed with the devices, checked by id, revoked on sign-out', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const t = await signInClient(env, api);
    assert.equal(t.user.email, 'owner@example.com');
    assert.equal(t.user.id, env.userId);

    const devices = (await api('GET', '/account/sessions')).body.sessions as { id: string; device_label: string }[];
    assert.ok(devices.some((d) => d.id === t.session_id && d.device_label.startsWith('Budget')));

    const check = () => anon(env.app, 'POST', '/sso/session', { client_id: CLIENT_ID, client_secret: SECRET, session_id: t.session_id });
    assert.equal((await check()).body.active, true);
    assert.equal((await check()).body.user.email, 'owner@example.com');
    assert.equal((await anon(env.app, 'POST', '/sso/session', { client_id: CLIENT_ID, client_secret: 'nope', session_id: t.session_id })).status, 401);

    // Signing out of note_me in the browser leaves the app's session alone…
    await api('POST', '/auth/logout');
    assert.equal((await check()).body.active, true);
    // …the app's own sign-out ends it.
    assert.equal((await anon(env.app, 'POST', '/sso/revoke', { client_id: CLIENT_ID, client_secret: SECRET, session_id: t.session_id })).status, 200);
    assert.equal((await check()).body.active, false);
  } finally {
    await env.close();
  }
});

test('suspension, a password change and revoking the device all end the app session', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const check = (id: string) => anon(env.app, 'POST', '/sso/session', { client_id: CLIENT_ID, client_secret: SECRET, session_id: id });

    const a = await signInClient(env, api);
    assert.equal((await api('DELETE', `/account/sessions/${a.session_id}`)).status, 200);
    assert.equal((await check(a.session_id)).body.active, false);

    const b = await signInClient(env, api);
    const pw = await api('POST', '/account/change-password', { current_password: 'correct horse battery staple', new_password: 'another long passphrase' });
    assert.equal(pw.status, 200);
    assert.equal((await check(b.session_id)).body.active, false);

    const api2 = await login(env.app, '10.0.0.2', 'owner@example.com', 'another long passphrase');
    const c = await signInClient(env, api2);
    await env.ctx.auth.setStatus('owner@example.com', 'suspended');
    assert.equal((await check(c.session_id)).body.active, false);
  } finally {
    await env.close();
  }
});

test("an app session id is not a browser session token", async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const t = await signInClient(env, api);
    const r = await env.app.inject({ method: 'GET', url: '/api/v1/account/me', headers: { cookie: `sid=${t.session_id}` } });
    assert.equal(r.statusCode, 401);
  } finally {
    await env.close();
  }
});

test('the app can add a note for the person behind its session, with its secret only', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const { session_id } = await signInClient(env, api);
    const make = (extra: Record<string, unknown>) =>
      anon(env.app, 'POST', '/sso/notes', { client_id: CLIENT_ID, client_secret: SECRET, session_id, title: 'Car repair', body: 'Brakes', ...extra });

    assert.equal((await make({ client_secret: 'y'.repeat(40) })).status, 401);
    assert.equal((await make({ session_id: 'nope' })).status, 401);
    const r = await make({});
    assert.equal(r.status, 201);
    const note = await api('GET', `/notes/${r.body.note_id}`);
    assert.equal(note.status, 200);
    assert.equal(note.body.title, 'Car repair');
    assert.equal(note.body.body, 'Brakes');
    assert.equal(note.body.status, 'active');

    // The person removed the app from their devices: it can no longer write here.
    const sessions = await api('GET', '/account/sessions');
    const appSession = sessions.body.sessions.find((x: { device_label: string }) => x.device_label.startsWith('Budget'));
    await api('DELETE', `/account/sessions/${appSession.id}`);
    assert.equal((await make({})).status, 401);
  } finally {
    await env.close();
  }
});

test('the app can ask which attached notes can still be opened', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const { session_id } = await signInClient(env, api);
    const call = (path: string, extra: Record<string, unknown>) =>
      anon(env.app, 'POST', path, { client_id: CLIENT_ID, client_secret: SECRET, session_id, ...extra });
    const make = async () => (await call('/sso/notes', { title: 'Taxi', body: 'x' })).body.note_id as string;
    const [kept, binned] = [await make(), await make()];
    const live = async () => (await call('/sso/notes/live', { note_ids: [kept, binned, uuid()] })).body.note_ids.sort();

    assert.deepEqual(await live(), [kept, binned].sort());
    await api('DELETE', `/notes/${binned}`);
    assert.deepEqual(await live(), [kept], 'in the trash, or never existed: not offered');
    await api('POST', `/trash/${binned}/restore`);
    assert.deepEqual(await live(), [kept, binned].sort(), 'restored: offered again');

    assert.deepEqual((await call('/sso/notes/live', { note_ids: [] })).body.note_ids, []);
    assert.equal((await call('/sso/notes/live', { note_ids: 'x' })).status, 400);
    assert.equal((await call('/sso/notes/live', { note_ids: Array(201).fill(kept) })).status, 400);
    assert.equal((await call('/sso/notes/live', { note_ids: [kept], client_secret: 'y'.repeat(40) })).status, 401);
    assert.equal((await call('/sso/notes/live', { note_ids: [kept], session_id: 'nope' })).status, 401);

    // Another person's note reads as gone.
    await env.db.prepare("INSERT INTO users (id, email, password_hash, created_at, updated_at) SELECT 'other', 'other@example.com', password_hash, created_at, updated_at FROM users LIMIT 1").run();
    await env.db.prepare('UPDATE notes SET user_id = ? WHERE id = ?').run('other', kept);
    assert.deepEqual(await live(), [binned]);
  } finally {
    await env.close();
  }
});

/** Stands in for the budget app's partner API and records what was asked. */
function fakeBudget() {
  const calls: { url: string; auth: string; client: string; body: any }[] = [];
  let reply: (url: string, body: any) => { status: number; body: unknown } = (url, body) =>
    url.endsWith('/by-notes')
      ? { status: 200, body: { entries: [{ id: 'e1', type: 'expense', name: 'Taxi', amount: 12000, occurredOn: '2026-12-15', noteId: body.note_ids[0], deleted: false }] } }
      : { status: 201, body: { entry: { id: 'e2', ...body, noteId: body.note_id, occurredOn: body.occurred_on, deleted: false } } };
  const fetch = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = JSON.parse(String(init.body));
    calls.push({ url, auth: headers.Authorization!, client: headers['X-Client-Id']!, body });
    const r = reply(url, body);
    if (r.status === 0) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { fetch, calls, setReply: (fn: typeof reply) => (reply = fn) };
}

test('notes show and add budget entries through the budget app, for the owner of the note only', async () => {
  const budget = fakeBudget();
  const env = await setup({ env: { ...SSO_ENV, SSO_CLIENT_API_URL: 'http://budget-api.internal:3000/' }, fetch: budget.fetch });
  try {
    const api = await login(env.app);
    const noteId = uuid();
    await api('POST', '/notes', { id: noteId, title: 'Taxi', body: '120 baht' });

    const list = await api('GET', `/linked?note_id=${noteId}`);
    assert.equal(list.status, 200);
    assert.equal(list.body.entries[0].amount, 12000);
    assert.deepEqual(budget.calls[0], {
      url: 'http://budget-api.internal:3000/api/v1/partner/entries/by-notes',
      auth: `Bearer ${SECRET}`,
      client: CLIENT_ID,
      body: { subject: env.userId, note_ids: [noteId] },
    });

    const add = await api('POST', '/linked/entries', { note_id: noteId, type: 'expense', name: 'Taxi', amount: 12000, occurred_on: '2026-12-15' });
    assert.equal(add.status, 201);
    assert.deepEqual(budget.calls[1]!.body, { subject: env.userId, note_id: noteId, type: 'expense', name: 'Taxi', amount: 12000, occurred_on: '2026-12-15' });

    // Someone else's note behaves as missing, and the budget app is never asked.
    const { api: other } = await newUser(env, 'other@example.com');
    const before = budget.calls.length;
    assert.equal((await other('GET', `/linked?note_id=${noteId}`)).status, 404);
    assert.equal((await other('POST', '/linked/entries', { note_id: noteId, type: 'expense', name: 'x', amount: 1 })).status, 404);
    assert.equal(budget.calls.length, before);

    // How the budget app's answers come back.
    budget.setReply(() => ({ status: 404, body: { error: { code: 'PARTNER_USER_UNKNOWN' } } }));
    assert.equal((await api('GET', `/linked?note_id=${noteId}`)).body.error.code, 'LINKED_ACCOUNT_MISSING');
    budget.setReply(() => ({ status: 400, body: { error: { code: 'VALIDATION_FAILED', fields: { amount: { code: 'FIELD_AMOUNT_RANGE' } } } } }));
    const bad = await api('POST', '/linked/entries', { note_id: noteId, type: 'expense', name: 'x', amount: 0 });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.error.fields, { amount: 'FIELD_AMOUNT_RANGE' });
    budget.setReply(() => ({ status: 0, body: null }));
    const down = await api('GET', `/linked?note_id=${noteId}`);
    assert.equal(down.status, 502);
    assert.equal(down.body.error.code, 'LINKED_APP_UNAVAILABLE');
  } finally {
    await env.close();
  }
});

test('without a linked app there is nothing to link', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    assert.equal((await api('GET', `/linked?note_id=${uuid()}`)).status, 404);
  } finally {
    await env.close();
  }
});

test('the app can make a to-do list, with its items in order', async () => {
  const env = await setup({ env: SSO_ENV });
  try {
    const api = await login(env.app);
    const { session_id } = await signInClient(env, api);
    const r = await anon(env.app, 'POST', '/sso/notes', {
      client_id: CLIENT_ID, client_secret: SECRET, session_id, title: 'Savings: Laptop', body: 'ignored', kind: 'todo',
      items: ['Save Dec 2026 · ฿8,333.34', 'Save Jan 2027 · ฿8,333.34', 'Save Feb 2027 · ฿8,333.32'],
    });
    assert.equal(r.status, 201);
    const note = (await api('GET', `/notes/${r.body.note_id}`)).body;
    assert.equal(note.kind, 'todo');
    assert.equal(note.body, '');
    assert.deepEqual(note.items.map((i: { text: string }) => i.text), ['Save Dec 2026 · ฿8,333.34', 'Save Jan 2027 · ฿8,333.34', 'Save Feb 2027 · ฿8,333.32']);
    const tooMany = await anon(env.app, 'POST', '/sso/notes', { client_id: CLIENT_ID, client_secret: SECRET, session_id, title: 'x', kind: 'todo', items: Array(121).fill('a') });
    assert.equal(tooMany.status, 400);
  } finally {
    await env.close();
  }
});

test('deposits and entries can come from a to-do item of the person’s own note only', async () => {
  const budget = fakeBudget();
  budget.setReply((url, body) =>
    url.endsWith('/savings/goals')
      ? { status: 200, body: { goals: [{ id: 'g1', name: 'Laptop', targetAmount: 1, saved: 0, targetMonth: null, noteId: null }] } }
      : url.endsWith('/by-notes')
        ? { status: 200, body: { entries: [], deposits: [{ id: 'd1', goalId: 'g1', goalName: 'Laptop', amount: 100, noteId: body.note_ids[0], noteItemIds: ['x'], deleted: false }], goals: [] } }
        : { status: 201, body: { ok: true, sent: body } },
  );
  const env = await setup({ env: SSO_ENV, fetch: budget.fetch });
  try {
    const api = await login(env.app);
    const noteId = uuid();
    const itemId = uuid();
    const otherNote = uuid();
    const otherItem = uuid();
    await api('POST', '/notes', { id: noteId, kind: 'todo', title: 'Shopping' });
    await api('POST', `/notes/${noteId}/items`, { id: itemId, text: 'Milk 45' });
    await api('POST', '/notes', { id: otherNote, kind: 'todo', title: 'Other' });
    await api('POST', `/notes/${otherNote}/items`, { id: otherItem, text: 'x' });

    const links = (await api('GET', `/linked?note_id=${noteId}`)).body;
    assert.equal(links.deposits[0].goalName, 'Laptop');
    assert.deepEqual(links.entries, []);
    assert.deepEqual((await api('GET', '/linked/goals')).body.goals.map((g: { id: string }) => g.id), ['g1']);

    const dep = await api('POST', '/linked/deposits', { note_id: noteId, item_ids: [itemId], goal_id: 'g1', amount: 4500, occurred_on: '2026-12-15' });
    assert.equal(dep.status, 201);
    assert.deepEqual(budget.calls.at(-1)!.body, { subject: env.userId, note_id: noteId, note_item_ids: [itemId], goal_id: 'g1', amount: 4500, occurred_on: '2026-12-15' });
    assert.ok(budget.calls.at(-1)!.url.endsWith('/api/v1/partner/savings/deposits'));

    await api('POST', '/linked/entries', { note_id: noteId, item_ids: [itemId, itemId], type: 'expense', name: 'Milk', amount: 4500 });
    assert.deepEqual(budget.calls.at(-1)!.body.note_item_ids, [itemId]);

    // An item of a different note is refused here, before the budget app is asked.
    const before = budget.calls.length;
    const wrong = await api('POST', '/linked/entries', { note_id: noteId, item_ids: [itemId, otherItem], type: 'expense', name: 'x', amount: 1 });
    assert.equal(wrong.status, 404);
    assert.equal(budget.calls.length, before);
  } finally {
    await env.close();
  }
});
