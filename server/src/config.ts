import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');

export interface Config {
  port: number;
  host: string;
  /** postgres://…; undefined = the embedded database in pgliteDir. */
  databaseUrl: string | undefined;
  pgliteDir: string | undefined;
  /** Folder of the built web app; null = something else serves it. */
  webDist: string | null;
  cookieSecure: boolean;
  trustProxy: boolean;
  sessionDays: number;
  trashDays: number;
  jobsEnabled: boolean;
  /** Lets a scheduler outside this process start the jobs (GET /api/v1/cron). */
  cronSecret: string | undefined;
  /** Public address of the app, used in links inside e-mails. */
  appUrl: string;
  /** open: anyone may sign up · invite: needs an invite code · closed: no sign-up (FR-5.2). */
  registrationMode: 'open' | 'invite' | 'closed';
  /** Days an unverified account is kept before it is deleted. */
  unverifiedDays: number;
  mail: {
    /** smtp://user:pass@host:587 · "log" prints mails to the server log (development only). */
    transport: string;
    from: string;
  };
  quota: { notes: number; bytes: number };
  /** Cloudflare Turnstile secret; when set (and feature "captcha" is on) sign-up needs a token. */
  turnstileSecret: string | undefined;
  turnstileSiteKey: string | undefined;
  backup: {
    dir: string;
    command: string | undefined;
    encryptionKey: string | undefined;
    hourUtc: number;
    keepDaily: number;
    keepWeekly: number;
  };
  /** Feature flags: FEATURES=-search disables the search module, +x enables x. */
  features: Record<string, boolean>;
  /** Another app that signs people in with their note_me account; null = single sign-on is off. */
  sso: SsoClient | null;
}

export interface SsoClient {
  clientId: string;
  clientSecret: string;
  /** Shown to the person, and in the device list (e.g. "Budget"). */
  clientName: string;
  /** Exact callback addresses the app may be sent back to. */
  redirectUris: string[];
  /** The app's home page, for the app switcher: SSO_CLIENT_URL, or the origin of the first callback address. */
  clientUrl: string;
  /** Where this server reaches the app's API (entries attached to notes): SSO_CLIENT_API_URL, or the origin of clientUrl. */
  clientApiUrl: string;
}

function loadSso(env: NodeJS.ProcessEnv): SsoClient | null {
  const clientId = env.SSO_CLIENT_ID?.trim();
  if (!clientId) return null;
  const clientSecret = env.SSO_CLIENT_SECRET ?? '';
  if (clientSecret.length < 32) throw new Error('SSO_CLIENT_SECRET must be at least 32 characters');
  const redirectUris = (env.SSO_REDIRECT_URIS ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!redirectUris.length) throw new Error('SSO_REDIRECT_URIS is required when SSO_CLIENT_ID is set');
  for (const u of redirectUris) new URL(u); // throws on a malformed address
  const clientUrl = new URL(env.SSO_CLIENT_URL?.trim() || new URL(redirectUris[0]!).origin + '/').toString();
  const clientApiUrl = new URL(env.SSO_CLIENT_API_URL?.trim() || clientUrl).origin;
  return { clientId, clientSecret, clientName: env.SSO_CLIENT_NAME?.trim() || clientId, redirectUris, clientUrl, clientApiUrl };
}

const DEFAULT_FEATURES: Record<string, boolean> = {
  search: true,
  data: true,
  backup: true,
  captcha: true,
};

function resolvePath(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(ROOT, p);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const features = { ...DEFAULT_FEATURES };
  for (const raw of (env.FEATURES ?? '').split(',')) {
    const f = raw.trim();
    if (!f) continue;
    if (f.startsWith('-')) features[f.slice(1)] = false;
    else features[f.replace(/^\+/, '')] = true;
  }
  // On Vercel the public address is known, and mail that is only logged would leave new accounts
  // unconfirmed for good: sign-up stays closed until there is a mail server.
  const vercelHost = env.VERCEL_ENV === 'production' ? env.VERCEL_PROJECT_PRODUCTION_URL : env.VERCEL_URL;
  const appUrl = env.APP_URL || (vercelHost ? `https://${vercelHost}` : 'http://localhost:3000');
  const mailTransport = env.MAIL_TRANSPORT || 'log';
  const registrationMode = env.REGISTRATION_MODE || (env.VERCEL && mailTransport === 'log' ? 'closed' : 'open');
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '127.0.0.1',
    databaseUrl: env.DATABASE_URL || undefined,
    pgliteDir: resolvePath(env.PGLITE_DIR || 'data/pg'),
    webDist: resolvePath(env.WEB_DIST ?? 'web/dist'),
    cookieSecure: env.COOKIE_SECURE !== 'false',
    trustProxy: env.TRUST_PROXY === 'true',
    sessionDays: Number(env.SESSION_DAYS ?? 90),
    trashDays: Number(env.TRASH_DAYS ?? 30),
    jobsEnabled: env.JOBS !== 'off',
    cronSecret: env.CRON_SECRET || undefined,
    appUrl: appUrl.replace(/\/+$/, ''),
    registrationMode: registrationMode === 'invite' || registrationMode === 'closed' ? registrationMode : 'open',
    unverifiedDays: Number(env.UNVERIFIED_DAYS ?? 7),
    mail: {
      transport: mailTransport,
      from: env.MAIL_FROM ?? 'note_me <no-reply@localhost>',
    },
    quota: {
      notes: Number(env.QUOTA_NOTES ?? 20_000),
      bytes: Number(env.QUOTA_MB ?? 200) * 1024 * 1024,
    },
    turnstileSecret: env.TURNSTILE_SECRET || undefined,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || undefined,
    backup: {
      dir: resolvePath(env.BACKUP_DIR ?? 'data/backups'),
      command: env.BACKUP_COMMAND || undefined,
      encryptionKey: env.BACKUP_ENCRYPTION_KEY || undefined,
      hourUtc: Number(env.BACKUP_HOUR_UTC ?? 20),
      keepDaily: 14,
      keepWeekly: 8,
    },
    features,
    sso: loadSso(env),
  };
}
