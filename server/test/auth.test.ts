import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, anon, tokenFrom, clientFor, EMAIL, PASSWORD } from './helpers.ts';
import { rollback } from '../src/db/migrate.ts';

const NEW_PW = 'a brand new passphrase';

test('no session = no access on every endpoint except the public auth ones', async () => {
  const env = await setup();
  try {
    const endpoints: [string, string][] = [
      ['GET', '/api/v1/notes'], ['POST', '/api/v1/notes'], ['GET', '/api/v1/notes/abcdefgh'], ['PATCH', '/api/v1/notes/abcdefgh'],
      ['POST', '/api/v1/notes/abcdefgh/move'], ['DELETE', '/api/v1/notes/abcdefgh'], ['POST', '/api/v1/notes/abcdefgh/items'],
      ['PATCH', '/api/v1/items/abcdefgh'], ['POST', '/api/v1/items/abcdefgh/move'], ['DELETE', '/api/v1/items/abcdefgh'],
      ['POST', '/api/v1/capture'], ['GET', '/api/v1/search?q=abc'], ['GET', '/api/v1/trash'], ['POST', '/api/v1/trash/abcdefgh/restore'],
      ['DELETE', '/api/v1/trash/abcdefgh'], ['DELETE', '/api/v1/trash'], ['POST', '/api/v1/sync/push'], ['GET', '/api/v1/sync/pull'],
      ['GET', '/api/v1/data/export'], ['POST', '/api/v1/data/import'],
      ['POST', '/api/v1/auth/logout'], ['GET', '/api/v1/account/me'], ['PATCH', '/api/v1/account/settings'], ['PATCH', '/api/v1/account/profile'],
      ['POST', '/api/v1/account/change-password'], ['POST', '/api/v1/account/change-email'], ['GET', '/api/v1/account/sessions'],
      ['DELETE', '/api/v1/account/sessions'], ['DELETE', '/api/v1/account/sessions/abcdefgh'], ['DELETE', '/api/v1/account'],
    ];
    for (const [method, url] of endpoints) {
      const r = await env.app.inject({ method: method as any, url, headers: { 'x-requested-with': 'note-me' }, payload: method === 'GET' ? undefined : {} });
      assert.equal(r.statusCode, 401, `${method} ${url}`);
      assert.equal(r.json().error.code, 'AUTH_REQUIRED');
    }
    // the public ones answer without a session
    assert.equal((await anon(env.app, 'GET', '/auth/config')).body.registration, 'open');
  } finally {
    await env.close();
  }
});

test('sign-up -> confirmation mail -> confirm signs in; unconfirmed cannot sign in', async () => {
  const env = await setup();
  try {
    const email = 'New.Person@Example.com';
    const weak = await anon(env.app, 'POST', '/auth/register', { email, password: 'short', accept_terms: true });
    assert.equal(weak.body.error.code, 'PASSWORD_WEAK');
    const containsEmail = await anon(env.app, 'POST', '/auth/register', { email, password: 'new.person-2026!', accept_terms: true });
    assert.equal(containsEmail.body.error.fields.password, 'contains_email');
    const noTerms = await anon(env.app, 'POST', '/auth/register', { email, password: NEW_PW });
    assert.equal(noTerms.body.error.fields.accept_terms, 'required');

    const r = await anon(env.app, 'POST', '/auth/register', { email, password: NEW_PW, display_name: 'Nok', accept_terms: true, locale: 'en' });
    assert.equal(r.status, 202);
    const mail = await env.lastMail('new.person@example.com');
    assert.equal(mail?.template, 'verify_email');
    assert.match(mail!.text, /^Welcome/); // the language chosen at sign-up
    assert.match(mail!.text, /https:\/\/notes\.test\/verify-email#token=/);

    // not confirmed yet: right password -> told to confirm; wrong password -> generic
    const before = await anon(env.app, 'POST', '/auth/login', { email, password: NEW_PW });
    assert.equal(before.status, 403);
    assert.equal(before.body.error.code, 'EMAIL_NOT_VERIFIED');
    assert.equal((await anon(env.app, 'POST', '/auth/login', { email, password: 'wrong password here' })).body.error.code, 'AUTH_INVALID_CREDENTIALS');

    const token = tokenFrom(mail!.text);
    const ok = await anon(env.app, 'POST', '/auth/verify-email', { token });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'new.person@example.com');
    assert.equal(ok.body.user.display_name, 'Nok');
    const api = clientFor(env.app, ok.raw.cookies.find((c) => c.name === 'sid')!.value);
    assert.equal((await api('GET', '/account/me')).body.email, 'new.person@example.com');
    // the link works once only
    assert.equal((await anon(env.app, 'POST', '/auth/verify-email', { token })).body.error.code, 'TOKEN_INVALID');
    // e-mail is case-insensitive at sign-in
    assert.equal((await anon(env.app, 'POST', '/auth/login', { email: 'NEW.PERSON@example.COM', password: NEW_PW })).status, 200);
  } finally {
    await env.close();
  }
});

test('sign-up with a taken e-mail answers exactly like a new one and warns the owner by mail', async () => {
  const env = await setup();
  try {
    const fresh = await anon(env.app, 'POST', '/auth/register', { email: 'fresh@example.com', password: NEW_PW, accept_terms: true });
    const taken = await anon(env.app, 'POST', '/auth/register', { email: EMAIL.toUpperCase(), password: NEW_PW, accept_terms: true }, '10.9.9.8');
    assert.equal(taken.status, fresh.status);
    assert.deepEqual(taken.body, fresh.body);
    assert.equal((await env.lastMail(EMAIL))?.template, 'account_exists');
    assert.equal(Number((await env.db.prepare('SELECT COUNT(*) n FROM users WHERE email = ?').get(EMAIL) as any).n), 1);
    // the owner's password is unchanged
    await login(env.app);
  } finally {
    await env.close();
  }
});

test('registration modes: closed refuses, invite needs a single-use code', async () => {
  const closed = await setup({ env: { REGISTRATION_MODE: 'closed' } });
  try {
    const r = await anon(closed.app, 'POST', '/auth/register', { email: 'a@example.com', password: NEW_PW, accept_terms: true });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'REGISTRATION_CLOSED');
    assert.equal((await anon(closed.app, 'GET', '/auth/config')).body.registration, 'closed');
  } finally {
    await closed.close();
  }
  const inv = await setup({ env: { REGISTRATION_MODE: 'invite' } });
  try {
    const none = await anon(inv.app, 'POST', '/auth/register', { email: 'a@example.com', password: NEW_PW, accept_terms: true });
    assert.equal(none.body.error.code, 'INVITE_INVALID');
    const { code } = await inv.ctx.auth.createInvite();
    const ok = await anon(inv.app, 'POST', '/auth/register', { email: 'a@example.com', password: NEW_PW, accept_terms: true, invite_code: code });
    assert.equal(ok.status, 202);
    const again = await anon(inv.app, 'POST', '/auth/register', { email: 'b@example.com', password: NEW_PW, accept_terms: true, invite_code: code }, '10.9.9.7');
    assert.equal(again.body.error.code, 'INVITE_INVALID');
  } finally {
    await inv.close();
  }
});

test('forgot password: same answer for any e-mail; link resets once and signs out every device', async () => {
  const env = await setup();
  try {
    const a = await login(env.app, '10.0.0.1');
    const unknown = await anon(env.app, 'POST', '/auth/forgot-password', { email: 'nobody@example.com' });
    const known = await anon(env.app, 'POST', '/auth/forgot-password', { email: EMAIL });
    assert.equal(unknown.status, 202);
    assert.deepEqual(unknown.body, known.body);
    assert.equal(await env.lastMail('nobody@example.com'), undefined);
    const mail = await env.lastMail(EMAIL);
    assert.equal(mail?.template, 'reset_password');
    const token = tokenFrom(mail!.text);

    const weak = await anon(env.app, 'POST', '/auth/reset-password', { token, new_password: 'short' });
    assert.equal(weak.body.error.code, 'PASSWORD_WEAK');
    // a weak attempt does not burn the link
    assert.equal((await anon(env.app, 'POST', '/auth/reset-password', { token, new_password: NEW_PW })).status, 200);
    assert.equal((await anon(env.app, 'POST', '/auth/reset-password', { token, new_password: NEW_PW + '!' })).body.error.code, 'TOKEN_INVALID');
    assert.equal((await a('GET', '/account/me')).status, 401);
    assert.equal((await env.lastMail(EMAIL))?.template, 'password_changed');
    await assert.rejects(login(env.app, '10.0.0.2'));
    await login(env.app, '10.0.0.2', EMAIL, NEW_PW);

    // expired links do not work
    await anon(env.app, 'POST', '/auth/forgot-password', { email: EMAIL });
    const t2 = tokenFrom((await env.lastMail(EMAIL))!.text);
    await env.db.exec("UPDATE email_tokens SET expires_at = '2000-01-01T00:00:00.000Z'");
    assert.equal((await anon(env.app, 'POST', '/auth/reset-password', { token: t2, new_password: 'yet another passphrase' })).body.error.code, 'TOKEN_INVALID');
  } finally {
    await env.close();
  }
});

test('login: cookie flags, CSRF header, fresh session each time, new device mail', async () => {
  const env = await setup({ env: { COOKIE_SECURE: 'true' } });
  try {
    const body = { email: EMAIL, password: PASSWORD, device_label: 'Laptop' };
    const noCsrf = await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: body });
    assert.equal(noCsrf.statusCode, 403);
    const ok = await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-requested-with': 'note-me' }, payload: body });
    assert.equal(ok.statusCode, 200);
    const c = ok.cookies.find((x) => x.name === 'sid')!;
    assert.equal(c.httpOnly, true);
    assert.equal(c.secure, true);
    assert.equal(c.sameSite, 'Strict');
    assert.match(String(ok.headers['content-security-policy']), /default-src 'self'/);
    assert.ok(ok.headers['strict-transport-security']);
    const write = await env.app.inject({ method: 'POST', url: '/api/v1/capture', headers: { cookie: `sid=${c.value}` }, payload: { text: 'x' } });
    assert.equal(write.statusCode, 403);

    // signing in again replaces the old session (no session fixation)
    const again = await env.app.inject({
      method: 'POST', url: '/api/v1/auth/login', headers: { 'x-requested-with': 'note-me', cookie: `sid=${c.value}` }, payload: body,
    });
    assert.notEqual(again.cookies.find((x) => x.name === 'sid')!.value, c.value);
    assert.equal((await clientFor(env.app, c.value)('GET', '/account/me')).status, 401);
    assert.equal((await env.lastMail(EMAIL))?.template, undefined);

    await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-requested-with': 'note-me' }, payload: { ...body, device_label: 'Phone' } });
    const mail = await env.lastMail(EMAIL);
    assert.equal(mail?.template, 'new_device');
    assert.match(mail!.text, /Phone/);
  } finally {
    await env.close();
  }
});

test('wrong password and unknown e-mail give the same answer; rate limit delays but never locks out', async () => {
  const env = await setup();
  try {
    const attempt = (email: string, password: string, ip = '1.2.3.4') => anon(env.app, 'POST', '/auth/login', { email, password }, ip);
    const wrongPw = await attempt(EMAIL, 'wrong-1');
    const noUser = await attempt('ghost@example.com', 'wrong-1');
    assert.equal(wrongPw.status, 401);
    assert.deepEqual(wrongPw.body, noUser.body);
    await attempt(EMAIL, 'wrong-2');
    const limited = await attempt(EMAIL, PASSWORD);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, 'AUTH_RATE_LIMITED');
    assert.ok(Number(limited.raw.headers['retry-after']) >= 1);
    // another IP is unaffected (per-e-mail limit has more free tries)
    assert.equal((await attempt(EMAIL, PASSWORD, '5.6.7.8')).status, 200);
    // after the delay passes, the owner can sign in again
    await env.db.exec("UPDATE auth_attempts SET attempted_at = '2000-01-01T00:00:00.000Z'");
    assert.equal((await attempt(EMAIL, PASSWORD)).status, 200);

    // per-e-mail: failures from many IPs slow down guesses at one account
    for (let i = 0; i < 6; i++) await attempt(EMAIL, 'wrong', `9.9.9.${i}`);
    assert.equal((await attempt(EMAIL, PASSWORD, '9.9.8.1')).status, 429);
  } finally {
    await env.close();
  }
});

test('sign-up and forgot-password are limited per hour', async () => {
  const env = await setup();
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await anon(env.app, 'POST', '/auth/register', { email: `u${i}@example.com`, password: NEW_PW, accept_terms: true }, '7.7.7.7')).status, 202);
    }
    assert.equal((await anon(env.app, 'POST', '/auth/register', { email: 'u9@example.com', password: NEW_PW, accept_terms: true }, '7.7.7.7')).status, 429);
    for (let i = 0; i < 3; i++) await anon(env.app, 'POST', '/auth/forgot-password', { email: EMAIL }, `8.8.8.${i}`);
    assert.equal((await anon(env.app, 'POST', '/auth/forgot-password', { email: EMAIL }, '8.8.8.9')).status, 429);
  } finally {
    await env.close();
  }
});

test('sessions: list, revoke one, revoke others; password change signs out other devices', async () => {
  const env = await setup();
  try {
    const a = await login(env.app, '10.0.0.1');
    const b = await login(env.app, '10.0.0.2');
    const list = await a('GET', '/account/sessions');
    assert.equal(list.body.sessions.length, 2);
    const other = list.body.sessions.find((s: any) => !s.current);
    assert.equal((await a('DELETE', `/account/sessions/${other.id}`)).status, 200);
    assert.equal((await b('GET', '/account/me')).status, 401);

    const c = await login(env.app, '10.0.0.3');
    const weak = await a('POST', '/account/change-password', { current_password: PASSWORD, new_password: 'short' });
    assert.equal(weak.body.error.code, 'PASSWORD_WEAK');
    const wrong = await a('POST', '/account/change-password', { current_password: 'nope', new_password: NEW_PW });
    assert.equal(wrong.body.error.code, 'PASSWORD_WRONG_CURRENT');
    assert.equal((await a('POST', '/account/change-password', { current_password: PASSWORD, new_password: NEW_PW })).status, 200);
    assert.equal((await c('GET', '/account/me')).status, 401);
    assert.equal((await a('GET', '/account/me')).status, 200);
    assert.equal((await env.lastMail(EMAIL))?.template, 'password_changed');
    assert.equal((await a('POST', '/auth/logout')).status, 200);
    assert.equal((await a('GET', '/account/me')).status, 401);
  } finally {
    await env.close();
  }
});

test('change e-mail: only after confirming the new address; old address is told', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    assert.equal((await api('POST', '/account/change-email', { new_email: 'moved@example.com', password: 'wrong' })).body.error.code, 'PASSWORD_WRONG_CURRENT');
    assert.equal((await api('POST', '/account/change-email', { new_email: 'moved@example.com', password: PASSWORD })).status, 202);
    assert.equal((await api('GET', '/account/me')).body.email, EMAIL); // not yet
    const mail = await env.lastMail('moved@example.com');
    assert.equal(mail?.template, 'change_email');
    const ok = await anon(env.app, 'POST', '/auth/verify-email', { token: tokenFrom(mail!.text) });
    assert.equal(ok.body.user.email, 'moved@example.com');
    assert.equal((await env.lastMail(EMAIL))?.template, 'email_changed');
    assert.equal((await api('GET', '/account/me')).status, 401); // other sessions signed out
    await login(env.app, '10.0.0.5', 'moved@example.com');
  } finally {
    await env.close();
  }
});

test('suspended account: existing sessions stop at once, sign-in refused', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    await env.ctx.auth.setStatus(EMAIL, 'suspended');
    assert.equal((await api('GET', '/account/me')).status, 401);
    const r = await anon(env.app, 'POST', '/auth/login', { email: EMAIL, password: PASSWORD });
    assert.equal(r.body.error.code, 'ACCOUNT_SUSPENDED');
    await env.ctx.auth.setStatus(EMAIL, 'active');
    await login(env.app);
  } finally {
    await env.close();
  }
});

test('unconfirmed accounts are removed after UNVERIFIED_DAYS', async () => {
  const env = await setup();
  try {
    await anon(env.app, 'POST', '/auth/register', { email: 'late@example.com', password: NEW_PW, accept_terms: true });
    assert.match(await env.ctx.auth.cleanup(), /unverified=0/);
    assert.match(await env.ctx.auth.cleanup(new Date(Date.now() + 8 * 86_400_000)), /unverified=1/);
    assert.equal(await env.db.prepare("SELECT 1 FROM users WHERE email = 'late@example.com'").get(), undefined);
    assert.ok(await env.db.prepare('SELECT 1 FROM users WHERE email = ?').get(EMAIL)); // confirmed accounts stay
  } finally {
    await env.close();
  }
});

test('profile and settings are stored per user', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const r = await api('PATCH', '/account/settings', { locale: 'en', settings: { capture_shortcut: 'Alt+M' } });
    assert.equal(r.body.locale, 'en');
    assert.equal(r.body.settings.capture_shortcut, 'Alt+M');
    assert.equal((await api('PATCH', '/account/settings', { locale: 'fr' })).status, 400);
    assert.equal((await api('PATCH', '/account/profile', { display_name: 'Ploy' })).body.display_name, 'Ploy');
    // error messages follow the user's language
    assert.equal((await api('GET', '/notes/abcdefgh')).body.error.message, 'Not found');
    assert.equal((await api('PATCH', '/account/settings', { locale: 'ja' })).body.locale, 'ja');
    assert.equal((await api('GET', '/notes/abcdefgh')).body.error.message, '見つかりません');
    // going back a version keeps the account, in a language that version knows
    await rollback(env.db, 1);
    assert.equal((await api('GET', '/account/me')).body.locale, 'en');
  } finally {
    await env.close();
  }
});
