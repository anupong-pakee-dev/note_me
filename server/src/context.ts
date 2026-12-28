import type { Config } from './config.ts';
import type { DB } from './db/index.ts';
import { EventBus } from './core/events.ts';
import { Scheduler, dailyAt, every } from './core/scheduler.ts';
import { createMailer, createTransport, type Mailer, type Transport } from './core/mailer.ts';
import { createAuthService, type AuthService } from './modules/auth/service.ts';
import { createRateLimiter, type RateLimiter } from './modules/auth/rateLimit.ts';
import { createNotesService, type NotesService } from './modules/notes/service.ts';
import { createSearchService, type SearchService } from './modules/search/service.ts';
import { createDataService, type DataService } from './modules/data/exportImport.ts';
import { runBackup } from './modules/data/backup.ts';
import { createSsoService, type SsoService } from './modules/sso/service.ts';
import { createLinkedService, type LinkedService } from './modules/linked/service.ts';

export interface AppContext {
  config: Config;
  db: DB;
  events: EventBus;
  scheduler: Scheduler;
  mailer: Mailer;
  auth: AuthService;
  rateLimiter: RateLimiter;
  notes: NotesService;
  search: SearchService | null;
  data: DataService;
  sso: SsoService;
  /** Budget entries attached to notes (null when no app is linked). */
  linked: LinkedService | null;
}

/** Builds every module. Modules talk through service interfaces and events only. */
export async function createContext(
  config: Config,
  db: DB,
  log: (msg: string, err?: unknown) => void = () => {},
  opts: {
    transport?: Transport;
    fetch?: typeof fetch;
    /** Keeps the process alive for work that goes on after the response (Vercel's waitUntil). */
    background?: (work: Promise<void>) => void;
  } = {},
): Promise<AppContext> {
  const events = new EventBus();
  const scheduler = new Scheduler(db, log);
  const transport = opts.transport ?? createTransport(config.mail.transport, config.mail.from, (m) => log(m));
  const baseMailer = createMailer(db, transport);
  // Mail goes out once its change is saved, without the request waiting for it.
  // One run after the other: a mail queued during a run gets the next one.
  let sending: Promise<void> = Promise.resolve();
  const sendSoon = () => {
    sending = sending.then(() => scheduler.runNow('send-mail')).catch((err: unknown) => log('sending mail failed', err));
    opts.background?.(sending);
  };
  const mailer: Mailer = {
    ...baseMailer,
    async enqueue(...args) {
      await baseMailer.enqueue(...args);
      if (config.jobsEnabled) db.afterCommit(sendSoon);
    },
  };
  const auth = createAuthService(db, mailer, {
    sessionDays: config.sessionDays,
    appUrl: config.appUrl,
    registrationMode: config.registrationMode,
    unverifiedDays: config.unverifiedDays,
  });
  const notes = createNotesService(db, events, { locale: (uid) => auth.locale(uid), trashDays: config.trashDays, quota: config.quota });
  const search = config.features.search !== false ? createSearchService(db) : null;
  const data = createDataService(db, events, { quota: config.quota });

  scheduler.add({ name: 'send-mail', isDue: every(60_000), run: () => mailer.flush() });
  scheduler.add({ name: 'purge-trash', isDue: every(60 * 60_000), run: () => notes.purgeExpired() });
  scheduler.add({ name: 'cleanup-accounts', isDue: every(6 * 60 * 60_000), run: () => auth.cleanup() });
  if (config.features.backup !== false) {
    scheduler.add({ name: 'backup', isDue: dailyAt(config.backup.hourUtc), run: () => runBackup(db, config.backup) });
  }

  return { config, db, events, scheduler, mailer, auth, rateLimiter: createRateLimiter(db), notes, search, data, sso: createSsoService(db, auth, config.sso, notes),
    linked: config.sso ? createLinkedService(config.sso, notes, opts.fetch ?? fetch) : null,
  };
}
