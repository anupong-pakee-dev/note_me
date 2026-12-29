import crypto from 'node:crypto';
import { type DB, type Row, lockUser, nowIso, tx } from '../../db/index.ts';
import { AppError } from '../../core/errors.ts';
import type { Mailer } from '../../core/mailer.ts';
import { hashPassword, passwordProblem, verifyPassword } from './password.ts';
import { DEFAULT_LOCALE, type Locale, isLocale, toLocale } from '../../core/locale.ts';

const DAY = 86_400_000;
const HOUR = 3600_000;
const VERIFY_TTL = 24 * HOUR;
const RESET_TTL = HOUR;

// Same cost as a real check, so timing does not reveal whether an account exists.
const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export interface Session {
  id: string;
  user_id: string;
  device_label: string;
  created_at: string;
  last_used_at: string;
  expires_at: string;
}

export interface Me {
  id: string;
  email: string;
  display_name: string;
  locale: string;
  settings: Record<string, unknown>;
}

export type TokenPurpose = 'verify_email' | 'reset_password' | 'change_email';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const EMAIL_RE = /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[^\s@<>(),;:"\[\]\\]+$/;

/** Lower-cased, trimmed e-mail, or null when it is not a plausible address. */
export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

export interface AuthOptions {
  sessionDays: number;
  appUrl: string;
  registrationMode: 'open' | 'invite' | 'closed';
  unverifiedDays: number;
}

export function createAuthService(db: DB, mailer: Mailer, opts: AuthOptions) {
  const sessionMs = opts.sessionDays * DAY;

  const userById = async (id: string) => await db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
  const userByEmail = async (email: string) => await db.prepare('SELECT * FROM users WHERE email = ?').get(email) as Row | undefined;
  const link = (path: string, token: string) => `${opts.appUrl}${path}#token=${token}`;

  async function audit(userId: string | null, event: string, ip: string | null = null, detail = ''): Promise<void> {
    await db.prepare('INSERT INTO audit_log (user_id, event, ip, detail, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, event, ip, detail, nowIso());
  }

  /** Issues a one-time token; only its hash is stored. Older tokens of the same purpose stop working. */
  async function issueToken(userId: string, purpose: TokenPurpose, ttl: number, newEmail: string | null = null): Promise<string> {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await db.prepare('UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').run(nowIso(), userId, purpose);
    await db.prepare(
      'INSERT INTO email_tokens (id, user_id, purpose, token_hash, new_email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(crypto.randomUUID(), userId, purpose, sha256(token), newEmail, new Date(now + ttl).toISOString(), new Date(now).toISOString());
    return token;
  }

  /** Marks a token used and returns it; any problem gives the same error. */
  async function consumeToken(token: unknown, purposes: TokenPurpose[]): Promise<Row> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new AppError(400, 'TOKEN_INVALID');
    const row = await db.prepare('SELECT * FROM email_tokens WHERE token_hash = ?').get(sha256(token)) as Row | undefined;
    if (!row || row.used_at || !purposes.includes(row.purpose) || Date.parse(String(row.expires_at)) <= Date.now()) {
      throw new AppError(400, 'TOKEN_INVALID');
    }
    // Only one request can use the link, even when two arrive at once.
    const used = await db.prepare('UPDATE email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowIso(), row.id);
    if (!used.changes) throw new AppError(400, 'TOKEN_INVALID');
    return row;
  }

  async function sendVerification(user: Row): Promise<void> {
    const token = await issueToken(String(user.id), 'verify_email', VERIFY_TTL);
    await mailer.enqueue(String(user.email), 'verify_email', String(user.locale), { link: link('/verify-email', token) });
  }

  async function revokeSessions(userId: string, keepId: string | null = null): Promise<number> {
    const r = await db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?').run(nowIso(), userId, keepId ?? '');
    return r.changes;
  }

  function weak(password: string, email: string, field = 'password'): void {
    const problem = passwordProblem(password, email);
    if (problem) throw new AppError(400, 'PASSWORD_WEAK', { [field]: problem });
  }

  async function insertUser(email: string, hash: string, locale: string, displayName: string, verified: boolean): Promise<Row> {
    const now = nowIso();
    const id = crypto.randomUUID();
    await db.prepare(
      `INSERT INTO users (id, email, email_verified_at, password_hash, display_name, locale, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
    ).run(id, email, verified ? now : null, hash, displayName, toLocale(locale), now, now);
    return (await userById(id))!;
  }

  /** Deletes a user and everything they own (FR-5.12). */
  async function purgeUser(userId: string): Promise<void> {
    await tx(db, async () => {
      await lockUser(db, userId);
      // Tables without a foreign key to users are cleaned by hand.
      await db.prepare('DELETE FROM tombstones WHERE user_id = ?').run(userId);
      await db.prepare('DELETE FROM applied_mutations WHERE user_id = ?').run(userId);
      await db.prepare('DELETE FROM todo_items WHERE user_id = ?').run(userId);
      await db.prepare('DELETE FROM notes WHERE user_id = ?').run(userId);
      await db.prepare('DELETE FROM users WHERE id = ?').run(userId); // sessions, tokens: ON DELETE CASCADE
    });
  }

  /** Shared rules for a session row: not revoked, not expired, account active and confirmed. */
  async function checkSession(row: Row | undefined): Promise<Session | null> {
    // A suspended account loses its sessions at once (FR-5.14).
    if (!row || row.revoked_at || row.status !== 'active' || !row.email_verified_at) return null;
    const now = new Date();
    if (new Date(String(row.expires_at)) <= now) return null;
    if (now.getTime() - new Date(String(row.last_used_at)).getTime() > 60_000) {
      row.last_used_at = now.toISOString();
      row.expires_at = new Date(now.getTime() + sessionMs).toISOString();
      await db.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?').run(row.last_used_at, row.expires_at, row.id);
    }
    return {
      id: String(row.id),
      user_id: String(row.user_id),
      device_label: String(row.device_label),
      created_at: String(row.created_at),
      last_used_at: String(row.last_used_at),
      expires_at: String(row.expires_at),
    };
  }

  const service = {
    audit,
    normalizeEmail,

    async hasUser(): Promise<boolean> {
      return !!await db.prepare('SELECT 1 FROM users LIMIT 1').get();
    },

    registrationMode(): AuthOptions['registrationMode'] {
      return opts.registrationMode;
    },

    /**
     * Sign-up (FR-5.1–5.4). The answer is the same whether or not the e-mail
     * already has an account; the owner of an existing account is told by mail.
     */
    async register(input: { email: unknown; password: unknown; display_name?: unknown; invite_code?: unknown; accept_terms?: unknown; locale?: string }, ip: string): Promise<void> {
      if (opts.registrationMode === 'closed') throw new AppError(403, 'REGISTRATION_CLOSED');
      const email = normalizeEmail(input.email);
      const fields: Record<string, string> = {};
      if (!email) fields.email = 'invalid';
      if (input.accept_terms !== true) fields.accept_terms = 'required';
      const displayName = typeof input.display_name === 'string' ? input.display_name.trim().slice(0, 80) : '';
      if (Object.keys(fields).length) throw new AppError(400, 'VALIDATION_FAILED', fields);
      const password = typeof input.password === 'string' ? input.password : '';
      weak(password, email!);

      const existing = await userByEmail(email!);
      let invite: Row | undefined;
      if (opts.registrationMode === 'invite') {
        const code = typeof input.invite_code === 'string' ? input.invite_code.trim() : '';
        invite = code ? (await db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(sha256(code)) as Row | undefined) : undefined;
        if (!invite || invite.used_at || Date.parse(String(invite.expires_at)) <= Date.now()) throw new AppError(400, 'INVITE_INVALID', { invite_code: 'invalid' });
      }

      if (existing) {
        await verifyPassword(password, DUMMY_HASH); // keeps the timing close to a real sign-up
        if (existing.email_verified_at) {
          await mailer.enqueue(email!, 'account_exists', String(existing.locale), {
            login: `${opts.appUrl}/login`,
            forgot: `${opts.appUrl}/forgot-password`,
          });
        } else {
          await sendVerification(existing);
        }
        await audit(String(existing.id), 'register.existing_email', ip);
        return;
      }

      const hash = await hashPassword(password);
      await tx(db, async () => {
        const user = await insertUser(email!, hash, input.locale ?? 'th', displayName, false);
        if (invite) {
          const used = await db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE code_hash = ? AND used_at IS NULL').run(nowIso(), user.id, invite.code_hash);
          if (!used.changes) throw new AppError(400, 'INVITE_INVALID', { invite_code: 'invalid' }); // someone else was faster
        }
        await sendVerification(user);
        await audit(String(user.id), 'register', ip);
      });
    },

    /** Sends a new confirmation link when the account exists and is not confirmed yet. */
    async resendVerification(emailInput: unknown): Promise<void> {
      const email = normalizeEmail(emailInput);
      const user = email ? await userByEmail(email) : undefined;
      if (user && !user.email_verified_at && user.status === 'active') await sendVerification(user);
    },

    /**
     * Confirms an e-mail from a link: a new account, or a change of e-mail.
     * Returns the user id so the caller can sign the device in.
     */
    async confirmEmail(token: unknown, ip: string): Promise<string> {
      return await tx(db, async () => {
        const t = await consumeToken(token, ['verify_email', 'change_email']);
        const user = await userById(String(t.user_id));
        if (!user || user.status !== 'active') throw new AppError(400, 'TOKEN_INVALID');
        const now = nowIso();
        if (t.purpose === 'verify_email') {
          await db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(now, now, user.id);
          await audit(String(user.id), 'email.verified', ip);
        } else {
          const newEmail = String(t.new_email);
          if (await userByEmail(newEmail)) throw new AppError(400, 'TOKEN_INVALID');
          await db.prepare('UPDATE users SET email = ?, email_verified_at = ?, updated_at = ? WHERE id = ?').run(newEmail, now, now, user.id);
          await revokeSessions(String(user.id));
          await mailer.enqueue(String(user.email), 'email_changed', String(user.locale), { new_email: newEmail });
          await audit(String(user.id), 'email.changed', ip);
        }
        return String(user.id);
      });
    },

    /**
     * Checks e-mail + password. Every failure looks the same; whether the
     * account is unconfirmed or suspended is told only after a correct password.
     */
    async login(emailInput: unknown, password: unknown): Promise<Row> {
      const email = normalizeEmail(emailInput);
      const user = email ? await userByEmail(email) : undefined;
      const ok = await verifyPassword(typeof password === 'string' ? password : '', user ? String(user.password_hash) : DUMMY_HASH);
      if (!user || !ok) throw new AppError(401, 'AUTH_INVALID_CREDENTIALS');
      if (user.status !== 'active') throw new AppError(403, 'ACCOUNT_SUSPENDED');
      if (!user.email_verified_at) throw new AppError(403, 'EMAIL_NOT_VERIFIED');
      return user;
    },

    /** Forgot password (FR-5.10): a link by mail, the same answer for every e-mail. */
    async forgotPassword(emailInput: unknown, ip: string): Promise<void> {
      const email = normalizeEmail(emailInput);
      const user = email ? await userByEmail(email) : undefined;
      if (!user || user.status !== 'active') return;
      const token = await issueToken(String(user.id), 'reset_password', RESET_TTL);
      await mailer.enqueue(String(user.email), 'reset_password', String(user.locale), { link: link('/reset-password', token) });
      await audit(String(user.id), 'password.reset_requested', ip);
    },

    /** Sets a new password from a reset link; every device is signed out. */
    async resetPassword(token: unknown, password: unknown, ip: string): Promise<void> {
      const pw = typeof password === 'string' ? password : '';
      const hash = await hashPassword(pw.length ? pw : 'x');
      await tx(db, async () => {
        const t = await consumeToken(token, ['reset_password']);
        const user = await userById(String(t.user_id));
        if (!user || user.status !== 'active') throw new AppError(400, 'TOKEN_INVALID');
        const problem = passwordProblem(pw, String(user.email));
        if (problem) {
          // Weak password: the error undoes the transaction, so the link stays usable for another try.
          throw new AppError(400, 'PASSWORD_WEAK', { new_password: problem });
        }
        const now = nowIso();
        // Opening the link proves the address, so it also confirms the e-mail.
        await db.prepare('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(hash, now, now, user.id);
        await revokeSessions(String(user.id));
        await mailer.enqueue(String(user.email), 'password_changed', String(user.locale));
        await audit(String(user.id), 'password.reset', ip);
      });
    },

    async changePassword(userId: string, current: string, next: string, keepSessionId: string, ip: string): Promise<void> {
      const user = (await userById(userId))!;
      if (!(await verifyPassword(String(current ?? ''), String(user.password_hash)))) {
        throw new AppError(400, 'PASSWORD_WRONG_CURRENT', { current_password: 'wrong' });
      }
      weak(next, String(user.email), 'new_password');
      const hash = await hashPassword(next);
      await tx(db, async () => {
        await db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), userId);
        await revokeSessions(userId, keepSessionId); // every other device is signed out
        await mailer.enqueue(String(user.email), 'password_changed', String(user.locale));
        await audit(userId, 'password.changed', ip);
      });
    },

    /** FR-5.11: takes effect once the new address is confirmed. The answer never says whether it is taken. */
    async requestEmailChange(userId: string, newEmailInput: unknown, password: unknown, ip: string): Promise<void> {
      const user = (await userById(userId))!;
      const newEmail = normalizeEmail(newEmailInput);
      if (!newEmail) throw new AppError(400, 'VALIDATION_FAILED', { new_email: 'invalid' });
      if (!(await verifyPassword(typeof password === 'string' ? password : '', String(user.password_hash)))) {
        throw new AppError(400, 'PASSWORD_WRONG_CURRENT', { password: 'wrong' });
      }
      if (newEmail === user.email) throw new AppError(400, 'VALIDATION_FAILED', { new_email: 'same' });
      await audit(userId, 'email.change_requested', ip);
      if (await userByEmail(newEmail)) return;
      const token = await issueToken(userId, 'change_email', VERIFY_TTL, newEmail);
      await mailer.enqueue(newEmail, 'change_email', String(user.locale), { link: link('/verify-email', token) });
    },

    /** FR-5.12: removes the account and all its data, after checking the password. */
    async deleteAccount(userId: string, password: unknown, ip: string): Promise<void> {
      const user = (await userById(userId))!;
      if (!(await verifyPassword(typeof password === 'string' ? password : '', String(user.password_hash)))) {
        throw new AppError(400, 'PASSWORD_WRONG_CURRENT', { password: 'wrong' });
      }
      await purgeUser(userId);
      await mailer.enqueue(String(user.email), 'account_deleted', String(user.locale));
      await audit(userId, 'account.deleted', ip);
    },

    /** clientId: set when the session belongs to another app signed in through note_me (SSO). */
    async createSession(userId: string, deviceLabel: string, ip: string | null = null, clientId: string | null = null): Promise<{ token: string; session: Session }> {
      const user = (await userById(userId))!;
      const label = deviceLabel.slice(0, 200);
      // A sign-in from a device this account has not used before is reported by mail.
      const hadSessions = await db.prepare('SELECT 1 FROM sessions WHERE user_id = ? LIMIT 1').get(userId);
      const knownDevice = await db.prepare('SELECT 1 FROM sessions WHERE user_id = ? AND device_label = ? LIMIT 1').get(userId, label);
      const token = crypto.randomBytes(32).toString('base64url');
      const now = new Date();
      const session: Session = {
        id: crypto.randomUUID(),
        user_id: userId,
        device_label: label,
        created_at: now.toISOString(),
        last_used_at: now.toISOString(),
        expires_at: new Date(now.getTime() + sessionMs).toISOString(),
      };
      await db.prepare(
        'INSERT INTO sessions (id, user_id, token_hash, device_label, created_at, last_used_at, expires_at, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(session.id, userId, sha256(token), label, session.created_at, session.last_used_at, session.expires_at, clientId);
      if (hadSessions && !knownDevice) {
        await mailer.enqueue(String(user.email), 'new_device', String(user.locale), { device: label, time: session.created_at });
      }
      await audit(userId, clientId ? `sso.login:${clientId}` : 'login', ip, label);
      return { token, session };
    },

    /** Validates a token and slides its expiry forward (at most once a minute). */
    async validateSession(token: string | undefined): Promise<Session | null> {
      if (!token) return null;
      // Sessions of other apps (SSO) have no usable token here; they are checked by id.
      return checkSession(
        await db.prepare(`SELECT s.*, u.status, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.client_id IS NULL`).get(sha256(token)) as Row | undefined,
      );
    },

    /** Checks the session another app holds (SSO) by its id, with the same rules and sliding expiry. */
    async validateClientSession(id: string, clientId: string): Promise<Session | null> {
      return checkSession(
        await db.prepare(`SELECT s.*, u.status, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.client_id = ?`).get(id, clientId) as Row | undefined,
      );
    },

    async listSessions(userId: string): Promise<Omit<Session, 'user_id'>[]> {
      return await db
        .prepare(
          'SELECT id, device_label, created_at, last_used_at, expires_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC',
        )
        .all(userId, nowIso()) as unknown as Omit<Session, 'user_id'>[];
    },

    async revokeSession(userId: string, id: string): Promise<boolean> {
      const r = await db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(nowIso(), id, userId);
      return r.changes > 0;
    },

    async revokeOtherSessions(userId: string, keepId: string): Promise<number> {
      return await revokeSessions(userId, keepId);
    },

    async me(userId: string): Promise<Me> {
      const u = (await userById(userId))!;
      return {
        id: String(u.id),
        email: String(u.email),
        display_name: String(u.display_name),
        locale: String(u.locale),
        settings: JSON.parse(String(u.settings || '{}')),
      };
    },

    async locale(userId: string): Promise<string> {
      const r = await db.prepare('SELECT locale FROM users WHERE id = ?').get(userId) as Row | undefined;
      return String(r?.locale ?? 'th');
    },

    async updateProfile(userId: string, patch: { display_name?: unknown }): Promise<void> {
      if (typeof patch.display_name !== 'string' || patch.display_name.length > 80) {
        throw new AppError(400, 'VALIDATION_FAILED', { display_name: 'invalid' });
      }
      await db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?').run(patch.display_name.trim(), nowIso(), userId);
    },

    async updateSettings(userId: string, patch: { locale?: unknown; settings?: unknown }): Promise<void> {
      const fields: Record<string, string> = {};
      if (patch.locale !== undefined && !isLocale(patch.locale)) fields.locale = 'invalid';
      if (patch.settings !== undefined && (typeof patch.settings !== 'object' || patch.settings === null || Array.isArray(patch.settings)))
        fields.settings = 'invalid';
      if (patch.settings !== undefined && JSON.stringify(patch.settings).length > 20_000) fields.settings = 'too_large';
      if (Object.keys(fields).length) throw new AppError(400, 'VALIDATION_FAILED', fields);
      const cur = await service.me(userId);
      const locale = (patch.locale as string | undefined) ?? cur.locale;
      const settings = patch.settings ? { ...cur.settings, ...(patch.settings as object) } : cur.settings;
      await db.prepare('UPDATE users SET locale = ?, settings = ?, updated_at = ? WHERE id = ?').run(locale, JSON.stringify(settings), nowIso(), userId);
    },

    /** Scheduled cleanup: old sessions, attempts, tokens, and accounts never confirmed. */
    async cleanup(now = new Date()): Promise<string> {
      const iso = now.toISOString();
      const old = new Date(now.getTime() - 30 * DAY).toISOString();
      const s = await db.prepare('DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)').run(iso, old);
      const a = await db.prepare('DELETE FROM auth_attempts WHERE attempted_at < ?').run(new Date(now.getTime() - 2 * DAY).toISOString());
      const t = await db.prepare('DELETE FROM email_tokens WHERE expires_at < ?').run(old);
      const stale = await db
        .prepare('SELECT id FROM users WHERE email_verified_at IS NULL AND created_at < ?')
        .all(new Date(now.getTime() - opts.unverifiedDays * DAY).toISOString()) as Row[];
      for (const u of stale) {
        await purgeUser(String(u.id));
        await audit(String(u.id), 'account.unverified_removed');
      }
      await db.prepare('DELETE FROM audit_log WHERE created_at < ?').run(new Date(now.getTime() - 365 * DAY).toISOString());
      return `sessions=${s.changes} attempts=${a.changes} tokens=${t.changes} unverified=${stale.length}`;
    },

    // ---- Administration, used by the CLI only (FR-5.13) ----

    /** Creates a confirmed account directly (e.g. the first account when sign-up is closed). */
    async adminCreateUser(emailInput: string, password: string, locale: Locale = DEFAULT_LOCALE): Promise<string> {
      const email = normalizeEmail(emailInput);
      if (!email) throw new AppError(400, 'VALIDATION_FAILED', { email: 'invalid' });
      if (await userByEmail(email)) throw new AppError(409, 'USER_EXISTS');
      weak(password, email);
      const u = await insertUser(email, await hashPassword(password), locale, '', true);
      await audit(String(u.id), 'admin.user_created');
      return String(u.id);
    },

    async listUsers(): Promise<Row[]> {
      return await db
        .prepare(
          `SELECT u.id, u.email, u.display_name, u.status, u.email_verified_at, u.created_at,
                  (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id) notes,
                  (SELECT MAX(last_used_at) FROM sessions s WHERE s.user_id = u.id) last_seen
           FROM users u ORDER BY u.created_at`,
        )
        .all() as Row[];
    },

    async findUser(emailInput: string): Promise<Row> {
      const email = normalizeEmail(emailInput) ?? String(emailInput).trim().toLowerCase();
      const u = await userByEmail(email);
      if (!u) throw new AppError(404, 'NOT_FOUND');
      return u;
    },

    async setStatus(emailInput: string, status: 'active' | 'suspended'): Promise<void> {
      const u = await service.findUser(emailInput);
      await tx(db, async () => {
        await db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), u.id);
        if (status === 'suspended') await revokeSessions(String(u.id));
        await audit(String(u.id), `admin.${status}`);
      });
    },

    async adminResetPassword(emailInput: string, password: string): Promise<void> {
      const u = await service.findUser(emailInput);
      weak(password, String(u.email));
      const hash = await hashPassword(password);
      await tx(db, async () => {
        await db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), u.id);
        await revokeSessions(String(u.id));
        await audit(String(u.id), 'admin.password_reset');
      });
    },

    async adminSetEmail(oldEmail: string, newEmailInput: string): Promise<void> {
      const u = await service.findUser(oldEmail);
      const email = normalizeEmail(newEmailInput);
      if (!email) throw new AppError(400, 'VALIDATION_FAILED', { email: 'invalid' });
      if (await userByEmail(email)) throw new AppError(409, 'USER_EXISTS');
      await db.prepare('UPDATE users SET email = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(email, nowIso(), nowIso(), u.id);
      await audit(String(u.id), 'admin.email_changed');
    },

    async adminDeleteUser(emailInput: string): Promise<void> {
      const u = await service.findUser(emailInput);
      await purgeUser(String(u.id));
      await audit(String(u.id), 'admin.user_deleted');
    },

    /** Invite codes for REGISTRATION_MODE=invite: single use, with an expiry. */
    async createInvite(days = 7): Promise<{ code: string; expires_at: string }> {
      const code = crypto.randomBytes(9).toString('base64url');
      const now = Date.now();
      const expires_at = new Date(now + days * DAY).toISOString();
      await db.prepare('INSERT INTO invites (code_hash, created_at, expires_at) VALUES (?, ?, ?)').run(sha256(code), new Date(now).toISOString(), expires_at);
      return { code, expires_at };
    },
  };
  return service;
}

export type AuthService = ReturnType<typeof createAuthService>;
