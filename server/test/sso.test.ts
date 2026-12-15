import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, login, anon, type TestEnv } from './helpers.ts';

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
    env.db.prepare('UPDATE sso_codes SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await anon(env.app, 'POST', '/sso/token', { ...body, code: code3, code_verifier: v3 })).body.error.code, 'SSO_CODE_INVALID');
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
    env.ctx.auth.setStatus('owner@example.com', 'suspended');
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
