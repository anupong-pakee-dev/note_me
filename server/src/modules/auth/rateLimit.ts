import crypto from 'node:crypto';
import { type DB, type Row, nowIso } from '../../db/index.ts';

// Throttling for every public auth endpoint (NFR-3, section 9).
//
// Login: growing delays per IP, per e-mail and across the whole system.
// There is never a permanent lockout: an attacker must not be able to lock an
// owner out. The per-e-mail delay is capped low for the same reason.
//
// Sign-up, resend and forgot-password: a fixed number per hour, per IP and per
// e-mail. A request refused by the throttle is not counted as an attempt, so
// hammering does not extend the delay.

export type AttemptKind = 'login' | 'register' | 'forgot' | 'resend';

const LOGIN_FREE_PER_IP = 3;
const LOGIN_MAX_DELAY_IP_MS = 15 * 60_000;
const LOGIN_FREE_PER_EMAIL = 5;
const LOGIN_MAX_DELAY_EMAIL_MS = 5 * 60_000;
const GLOBAL_WINDOW_MS = 15 * 60_000;
const GLOBAL_FREE = 100;
const MAX_DELAY_GLOBAL_MS = 2 * 60_000;

const HOUR = 3600_000;
const HOURLY: Record<Exclude<AttemptKind, 'login'>, { ip: number; email: number }> = {
  register: { ip: 5, email: 3 },
  forgot: { ip: 10, email: 3 },
  resend: { ip: 10, email: 3 },
};

export const emailHash = (email: string) => crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

export function createRateLimiter(db: DB) {
  async function failures(column: 'ip' | 'email_hash', value: string, now: number): Promise<{ count: number; last: number }> {
    const since = new Date(now - 24 * HOUR).toISOString();
    const lastOk = await db
      .prepare(`SELECT MAX(attempted_at) t FROM auth_attempts WHERE kind = 'login' AND ${column} = ? AND success = 1`)
      .get(value) as Row;
    const from = lastOk?.t && lastOk.t > since ? String(lastOk.t) : since;
    const row = await db
      .prepare(`SELECT COUNT(*) n, MAX(attempted_at) last FROM auth_attempts WHERE kind = 'login' AND ${column} = ? AND success = 0 AND attempted_at > ?`)
      .get(value, from) as Row;
    return { count: Number(row.n), last: row.last ? Date.parse(String(row.last)) : 0 };
  }

  const backoff = (count: number, free: number, max: number, last: number, now: number) =>
    count >= free ? last + Math.min(1000 * 2 ** Math.min(count - free, 20), max) - now : 0;

  return {
    /** Milliseconds the caller must still wait before a login attempt (0 = may try now). */
    async loginRetryAfterMs(ip: string, email: string | null, now = Date.now()): Promise<number> {
      let wait = 0;
      const byIp = await failures('ip', ip, now);
      wait = Math.max(wait, backoff(byIp.count, LOGIN_FREE_PER_IP, LOGIN_MAX_DELAY_IP_MS, byIp.last, now));
      if (email) {
        const byEmail = await failures('email_hash', emailHash(email), now);
        wait = Math.max(wait, backoff(byEmail.count, LOGIN_FREE_PER_EMAIL, LOGIN_MAX_DELAY_EMAIL_MS, byEmail.last, now));
      }
      const g = await db
        .prepare("SELECT COUNT(*) n, MAX(attempted_at) last FROM auth_attempts WHERE kind = 'login' AND success = 0 AND attempted_at > ?")
        .get(new Date(now - GLOBAL_WINDOW_MS).toISOString()) as Row;
      wait = Math.max(wait, backoff(Number(g.n), GLOBAL_FREE, MAX_DELAY_GLOBAL_MS, g.last ? Date.parse(String(g.last)) : 0, now));
      return Math.max(0, wait);
    },

    /** For sign-up, resend and forgot: milliseconds until another request is allowed. */
    async retryAfterMs(kind: Exclude<AttemptKind, 'login'>, ip: string, email: string | null, now = Date.now()): Promise<number> {
      const limits = HOURLY[kind];
      const since = new Date(now - HOUR).toISOString();
      const check = async (column: 'ip' | 'email_hash', value: string, max: number) => {
        const rows = await db
          .prepare(`SELECT attempted_at FROM auth_attempts WHERE kind = ? AND ${column} = ? AND attempted_at > ? ORDER BY attempted_at DESC LIMIT ?`)
          .all(kind, value, since, max) as Row[];
        if (rows.length < max) return 0;
        return Date.parse(String(rows[max - 1]!.attempted_at)) + HOUR - now;
      };
      let wait = await check('ip', ip, limits.ip);
      if (email) wait = Math.max(wait, await check('email_hash', emailHash(email), limits.email));
      return Math.max(0, wait);
    },

    async record(kind: AttemptKind, ip: string, email: string | null, success: boolean): Promise<void> {
      await db.prepare('INSERT INTO auth_attempts (kind, ip, email_hash, attempted_at, success) VALUES (?, ?, ?, ?, ?)').run(
        kind, ip, email ? emailHash(email) : null, nowIso(), success ? 1 : 0,
      );
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
