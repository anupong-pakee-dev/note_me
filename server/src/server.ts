import { loadConfig } from './config.ts';
import { openDb } from './db/index.ts';
import { migrate } from './db/migrate.ts';
import { createContext } from './context.ts';
import { buildApp } from './app.ts';

const config = loadConfig();
const db = await openDb(config);
const ran = await migrate(db);
const ctx = await createContext(config, db, (msg, err) => (err ? console.error(msg, err) : console.log(msg)));
const app = await buildApp(ctx, { logger: true });

if (ran.length) app.log.info({ migrations: ran }, 'migrations applied');
app.log.info({ registration: config.registrationMode }, 'sign-up mode');
app.log.info({ database: config.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : config.pgliteDir }, 'database');
if (config.mail.transport === 'log') {
  app.log.warn('MAIL_TRANSPORT is "log": e-mails (with their links) are only written to this log. Set an smtp:// URL for real mail.');
}
if (!config.backup.command && config.features.backup !== false) {
  app.log.warn('BACKUP_COMMAND is not set: backups stay on this machine only (see FR-8.5).');
}
if (config.jobsEnabled) ctx.scheduler.start();

const shutdown = async () => {
  ctx.scheduler.stop();
  await app.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
