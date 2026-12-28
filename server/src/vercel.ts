import type { IncomingMessage, ServerResponse } from 'node:http';
import { attachDatabasePool, waitUntil } from '@vercel/functions';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createContext } from './context.ts';
import { openDb } from './db/index.ts';

const TICK_MS = 5 * 60_000;

/**
 * The API as a Vercel Function. Differences from server.ts: Vercel serves the web app,
 * migrations run once per deploy (vercel.json), there is no disk for backup files, and no
 * process stays up to run jobs: they run after a response, and once a day from Vercel Cron.
 */
async function start() {
  const config = loadConfig();
  config.trustProxy = true; // Vercel sets the forwarded address itself
  config.webDist = null;
  config.features.backup = false;
  const db = await openDb({ databaseUrl: config.databaseUrl, onPool: attachDatabasePool });
  const ctx = await createContext(config, db, (msg, err) => (err ? console.error(msg, err) : console.log(msg)), { background: waitUntil });
  const app = await buildApp(ctx, { logger: true });
  await app.ready();
  return { app, ctx };
}

let started: ReturnType<typeof start> | undefined;
let nextTick = 0;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  started ??= start().catch((err) => {
    started = undefined; // try again on the next request
    throw err;
  });
  const { app, ctx } = await started;
  if (Date.now() >= nextTick) {
    nextTick = Date.now() + TICK_MS;
    waitUntil(ctx.scheduler.tick().catch((err: unknown) => console.error('jobs failed', err)));
  }
  app.server.emit('request', req, res);
}
