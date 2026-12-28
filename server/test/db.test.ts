import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, uuid, PASSWORD } from './helpers.ts';
import { openDb, tx } from '../src/db/index.ts';
import { loadConfig } from '../src/config.ts';

test('transactions: services join them, nested ones undo alone, hooks wait for the commit', async () => {
  const db = await openDb({});
  try {
    await db.exec('CREATE TABLE t (v TEXT)');
    const values = async () => (await db.prepare('SELECT v FROM t ORDER BY v').all()).map((r) => r.v);
    const seen: string[] = [];
    await tx(db, async () => {
      await db.prepare('INSERT INTO t VALUES (?)').run('a');
      db.afterCommit(() => seen.push('outer'));
      await assert.rejects(
        tx(db, async () => {
          await db.prepare('INSERT INTO t VALUES (?)').run('b');
          db.afterCommit(() => seen.push('undone'));
          throw new Error('inner');
        }),
        /inner/,
      );
      assert.deepEqual(seen, []);
    });
    assert.deepEqual(await values(), ['a']);
    assert.deepEqual(seen, ['outer']);
    await assert.rejects(tx(db, async () => {
      await db.prepare('INSERT INTO t VALUES (?)').run('c');
      throw new Error('outer');
    }));
    assert.deepEqual(await values(), ['a']);
    // question marks inside quotes are text; a NUL cannot be stored and is dropped
    assert.deepEqual(await db.prepare("SELECT '?' q, ?2::text b, ?1::text a").get('x\0', 'y'), { q: '?', b: 'y', a: 'x' });
  } finally {
    await db.close();
  }
});

test('simultaneous pushes: each change number is used once and a resent batch applies once', async () => {
  const env = await setup();
  try {
    const api = await login(env.app);
    const batch = [1, 2, 3].map(() => ({ mid: uuid(), table: 'notes', op: 'upsert', id: uuid(), changes: { body: 'x' } }));
    const others = Array.from({ length: 6 }, () => [{ mid: uuid(), table: 'notes', op: 'upsert', id: uuid(), changes: { body: 'y' } }]);
    const res = await Promise.all([batch, batch, ...others].map((mutations) => api('POST', '/sync/push', { mutations })));
    for (const r of res) assert.ok(r.body.results.every((x: any) => x.status === 'applied'), JSON.stringify(r.body));
    const notes = (await api('GET', '/sync/pull')).body.notes;
    assert.equal(notes.length, 9);
    assert.equal(new Set(notes.map((n: any) => n.server_seq)).size, 9);
  } finally {
    await env.close();
  }
});

test('one-time links and invites work once even when used twice at the same moment', async () => {
  const env = await setup({ user: false, env: { REGISTRATION_MODE: 'invite' } });
  try {
    const { code } = await env.ctx.auth.createInvite();
    const join = (email: string) => env.ctx.auth.register({ email, password: PASSWORD, accept_terms: true, invite_code: code }, '1.1.1.1');
    const r = await Promise.allSettled([join('one@example.com'), join('two@example.com')]);
    assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
    assert.equal((await env.ctx.auth.listUsers()).length, 1);
  } finally {
    await env.close();
  }
});

test('queued mail is sent right after the change is saved, once, by one of several processes', async () => {
  const env = await setup({ env: { JOBS: 'on' } });
  try {
    await env.ctx.auth.forgotPassword('owner@example.com', '1.1.1.1');
    for (let i = 0; i < 100 && !env.mails.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(env.mails.length, 1);
    await env.db.prepare('UPDATE mail_outbox SET sent_at = NULL, next_attempt_at = ?').run(new Date(0).toISOString());
    await Promise.all([env.ctx.mailer.flush(), env.ctx.mailer.flush()]);
    assert.equal(env.mails.length, 2);
  } finally {
    await env.close();
  }
});

test('cron endpoint: off without a secret, and only with the right one', async () => {
  const call = (env: Awaited<ReturnType<typeof setup>>, authorization?: string) =>
    env.app.inject({ url: '/api/v1/cron', headers: authorization ? { authorization } : {} });
  const off = await setup({ user: false });
  const on = await setup({ user: false, env: { CRON_SECRET: 'cron secret' } });
  try {
    assert.equal((await call(off, 'Bearer undefined')).statusCode, 404);
    assert.equal((await call(on)).statusCode, 401);
    assert.equal((await call(on, 'Bearer wrong')).statusCode, 401);
    assert.equal(await on.ctx.scheduler.lastRun('purge-trash'), undefined);
    assert.equal((await call(on, 'Bearer cron secret')).statusCode, 200);
    assert.equal((await on.ctx.scheduler.lastRun('purge-trash'))!.last_status, 'ok');
  } finally {
    await off.close();
    await on.close();
  }
});

test('on Vercel: public address from the platform, sign-up closed until mail works', () => {
  const vercel = { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'my-notes.vercel.app', VERCEL_URL: 'x-1.vercel.app' };
  assert.equal(loadConfig(vercel).appUrl, 'https://my-notes.vercel.app');
  assert.equal(loadConfig({ ...vercel, VERCEL_ENV: 'preview' }).appUrl, 'https://x-1.vercel.app');
  assert.equal(loadConfig(vercel).registrationMode, 'closed');
  assert.equal(loadConfig({ ...vercel, MAIL_TRANSPORT: 'smtps://u:p@smtp.example.com' }).registrationMode, 'open');
  assert.equal(loadConfig({}).registrationMode, 'open');
});
