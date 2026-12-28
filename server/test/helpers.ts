import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { loadConfig, type Config } from '../src/config.ts';
import { openDb, type DB } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { createContext, type AppContext } from '../src/context.ts';
import { buildApp } from '../src/app.ts';
import type { SentMail } from '../src/core/mailer.ts';

export const PASSWORD = 'correct horse battery staple';
export const EMAIL = 'owner@example.com';

export interface TestEnv {
  app: FastifyInstance;
  ctx: AppContext;
  db: DB;
  dir: string;
  config: Config;
  /** Id of the first user (EMAIL / PASSWORD), when one was created. */
  userId: string;
  /** Mails handed to the transport, newest last (call ctx.mailer.flush() first). */
  mails: SentMail[];
  /** Sends queued mail and returns the newest mail to `to`. */
  lastMail: (to: string) => Promise<SentMail | undefined>;
  close: () => Promise<void>;
}

/** Embedded databases of finished tests, emptied for the next one: starting one takes far longer. */
const idle: DB[] = [];

/** An empty database: embedded, or a new one on the server at TEST_DATABASE_URL (the driver used in production). */
async function testDb(): Promise<{ db: DB; release: () => Promise<void> }> {
  const server = process.env.TEST_DATABASE_URL;
  if (server) {
    const url = new URL(server);
    url.pathname = `/note_me_test_${crypto.randomUUID().replaceAll('-', '')}`;
    const name = url.pathname.slice(1);
    const admin = await openDb({ databaseUrl: server });
    await admin.exec(`CREATE DATABASE ${name}`);
    const db = await openDb({ databaseUrl: url.toString() });
    return {
      db,
      async release() {
        await db.close();
        await admin.exec(`DROP DATABASE ${name}`);
        await admin.close();
      },
    };
  }
  const db = idle.pop() ?? (await openDb({}));
  return {
    db,
    async release() {
      await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
      idle.push(db);
    },
  };
}

export async function setup(opts: { user?: boolean; env?: Record<string, string>; fetch?: typeof fetch } = {}): Promise<TestEnv> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-me-test-'));
  const config = loadConfig({
    BACKUP_DIR: path.join(dir, 'backups'),
    WEB_DIST: path.join(dir, 'no-web'),
    COOKIE_SECURE: 'false',
    JOBS: 'off',
    APP_URL: 'https://notes.test',
    ...opts.env,
  });
  const { db, release } = await testDb();
  await migrate(db);
  const mails: SentMail[] = [];
  const ctx = await createContext(config, db, () => {}, { transport: async (m) => void mails.push(m), fetch: opts.fetch });
  const userId = opts.user !== false ? await ctx.auth.adminCreateUser(EMAIL, PASSWORD) : '';
  const app = await buildApp(ctx);
  return {
    app, ctx, db, dir, config, userId, mails,
    async lastMail(to: string) {
      await ctx.mailer.flush();
      return mails.filter((m) => m.to === to).at(-1);
    },
    async close() {
      await app.close();
      await release();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Signs in and returns a request helper carrying the session cookie and CSRF header. */
export async function login(app: FastifyInstance, ip = '10.0.0.1', email = EMAIL, password = PASSWORD) {
  const res = await app.inject({
    method: 'POST', url: '/api/v1/auth/login', remoteAddress: ip,
    headers: { 'x-requested-with': 'note-me' }, payload: { email, password, device_label: 'test' },
  });
  if (res.statusCode !== 200) throw new Error(`login failed ${res.statusCode} ${res.body}`);
  return clientFor(app, res.cookies.find((c) => c.name === 'sid')!.value, ip);
}

/** Creates a confirmed account directly and signs it in. */
export async function newUser(env: TestEnv, email: string, ip = '10.0.1.1') {
  const id = await env.ctx.auth.adminCreateUser(email, PASSWORD);
  return { id, api: await login(env.app, ip, email) };
}

/** An unauthenticated JSON request (CSRF header included). */
export async function anon(app: FastifyInstance, method: string, url: string, payload?: unknown, ip = '10.9.9.9') {
  const r = await app.inject({
    method: method as any, url: '/api/v1' + url, remoteAddress: ip,
    headers: { 'x-requested-with': 'note-me' },
    ...(payload !== undefined ? { payload: payload as any } : {}),
  });
  return { status: r.statusCode, body: r.body ? safeJson(r.body) : null, raw: r };
}

/** The token from a mailed link (…#token=xyz). */
export const tokenFrom = (text: string | undefined) => /#token=([\w-]+)/.exec(text ?? '')?.[1] ?? '';

export function clientFor(app: FastifyInstance, sid: string, ip = '10.0.0.1') {
  const cookie = { value: sid };
  return async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({
      method: method as any, url: '/api/v1' + url, remoteAddress: ip,
      headers: { 'x-requested-with': 'note-me', cookie: `sid=${cookie.value}` },
      ...(payload !== undefined ? { payload: payload as any } : {}),
    });
    return { status: r.statusCode, body: r.body ? safeJson(r.body) : null, raw: r };
  };
}

function safeJson(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export const uuid = () => crypto.randomUUID();
