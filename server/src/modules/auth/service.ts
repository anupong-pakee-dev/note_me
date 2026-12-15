import crypto from 'node:crypto';
import { type DB, type Row, nowIso, tx } from '../../db/index.ts';
import { AppError } from '../../core/errors.ts';
import type { Mailer } from '../../core/mailer.ts';
import { hashPassword, passwordProblem, verifyPassword } from './password.ts';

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

  const userById = (id: string) => db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
  const userByEmail = (email: string) => db.prepare('SELECT * FROM users WHERE email = ?').get(email) as Row | undefined;
  const link = (path: string, token: string) => `${opts.appUrl}${path}#token=${token}`;

  function audit(userId: string | null, event: string, ip: string | null = null, detail = ''): void {
    db.prepare('INSERT INTO audit_log (user_id, event, ip, detail, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, event, ip, detail, nowIso());
  }

  /** Issues a one-time token; only its hash is stored. Older tokens of the same purpose stop working. */
  function issueToken(userId: string, purpose: TokenPurpose, ttl: number, newEmail: string | null = null): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare('UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').run(nowIso(), userId, purpose);
    db.prepare(
      'INSERT INTO email_tokens (id, user_id, purpose, token_hash, new_email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(crypto.randomUUID(), userId, purpose, sha256(token), newEmail, new Date(now + ttl).toISOString(), new Date(now).toISOString());
    return token;
  }

  /** Marks a token used and returns it; any problem gives the same error. */
  function consumeToken(token: unknown, purposes: TokenPurpose[]): Row {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new AppError(400, 'TOKEN_INVALID');
    const row = db.prepare('SELECT * FROM email_tokens WHERE token_hash = ?').get(sha256(token)) as Row | undefined;
    if (!row || row.used_at || !purposes.includes(row.purpose) || Date.parse(String(row.expires_at)) <= Date.now()) {
      throw new AppError(400, 'TOKEN_INVALID');
    }
    db.prepare('UPDATE email_tokens SET used_at = ? WHERE id = ?').run(nowIso(), row.id);
    return row;
  }

  function sendVerification(user: Row): void {
    const token = issueToken(String(user.id), 'verify_email', VERIFY_TTL);
    mailer.enqueue(String(user.email), 'verify_email', String(user.locale), { link: link('/verify-email', token) });
  }

  function revokeSessions(userId: string, keepId: string | null = null): number {
    return Number(
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?').run(nowIso(), userId, keepId ?? '').changes,
    );
  }

  function weak(password: string, email: string, field = 'password'): void {
    const problem = passwordProblem(password, email);
    if (problem) throw new AppError(400, 'PASSWORD_WEAK', { [field]: problem });
  }

  async function insertUser(email: string, password: string, locale: string, displayName: string, verified: boolean): Promise<Row> {
    const hash = await hashPassword(password);
    const now = nowIso();
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO users (id, email, email_verified_at, password_hash, display_name, locale, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
    ).run(id, email, verified ? now : null, hash, displayName, locale === 'en' ? 'en' : 'th', now, now);
    return userById(id)!;
  }

  /** Deletes a user and everything they own (FR-5.12). */
  function purgeUser(userId: string): void {
    tx(db, () => {
      // Tables without a foreign key to users are cleaned by hand.
      db.prepare('DELETE FROM notes_fts WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM tombstones WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM applied_mutations WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM todo_items WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM notes WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId); // sessions, tokens: ON DELETE CASCADE
    });
  }

  /** Shared rules for a session row: not revoked, not expired, account active and confirmed. */
  function checkSession(row: Row | undefined): Session | null {
    // A suspended account loses its sessions at once (FR-5.14).
    if (!row || row.revoked_at || row.status !== 'active' || !row.email_verified_at) return null;
    const now = new Date();
    if (new Date(String(row.expires_at)) <= now) return null;
    if (now.getTime() - new Date(String(row.last_used_at)).getTime() > 60_000) {
      row.last_used_at = now.toISOString();
      row.expires_at = new Date(now.getTime() + sessionMs).toISOString();
      db.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?').run(row.last_used_at, row.expires_at, row.id);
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

    hasUser(): boolean {
      return !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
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

      const existing = userByEmail(email!);
      let invite: Row | undefined;
      if (opts.registrationMode === 'invite') {
        const code = typeof input.invite_code === 'string' ? input.invite_code.trim() : '';
        invite = code ? (db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(sha256(code)) as Row | undefined) : undefined;
        if (!invite || invite.used_at || Date.parse(String(invite.expires_at)) <= Date.now()) throw new AppError(400, 'INVITE_INVALID', { invite_code: 'invalid' });
      }

      if (existing) {
        await verifyPassword(password, DUMMY_HASH); // keeps the timing close to a real sign-up
        if (existing.email_verified_at) {
          mailer.enqueue(email!, 'account_exists', String(existing.locale), {
            login: `${opts.appUrl}/login`,
            forgot: `${opts.appUrl}/forgot-password`,
          });
        } else {
          sendVerification(existing);
        }
        audit(String(existing.id), 'register.existing_email', ip);
        return;
      }

      const user = await insertUser(email!, password, input.locale ?? 'th', displayName, false);
      tx(db, () => {
        if (invite) db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE code_hash = ?').run(nowIso(), user.id, invite.code_hash);
        sendVerification(user);
      });
      audit(String(user.id), 'register', ip);
    },

    /** Sends a new confirmation link when the account exists and is not confirmed yet. */
    resendVerification(emailInput: unknown): void {
      const email = normalizeEmail(emailInput);
      const user = email ? userByEmail(email) : undefined;
      if (user && !user.email_verified_at && user.status === 'active') sendVerification(user);
    },

    /**
     * Confirms an e-mail from a link: a new account, or a change of e-mail.
     * Returns the user id so the caller can sign the device in.
     */
    confirmEmail(token: unknown, ip: string): string {
      return tx(db, () => {
        const t = consumeToken(token, ['verify_email', 'change_email']);
        const user = userById(String(t.user_id));
        if (!user || user.status !== 'active') throw new AppError(400, 'TOKEN_INVALID');
        const now = nowIso();
        if (t.purpose === 'verify_email') {
          db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(now, now, user.id);
          audit(String(user.id), 'email.verified', ip);
        } else {
          const newEmail = String(t.new_email);
          if (userByEmail(newEmail)) throw new AppError(400, 'TOKEN_INVALID');
          db.prepare('UPDATE users SET email = ?, email_verified_at = ?, updated_at = ? WHERE id = ?').run(newEmail, now, now, user.id);
          revokeSessions(String(user.id));
          mailer.enqueue(String(user.email), 'email_changed', String(user.locale), { new_email: newEmail });
          audit(String(user.id), 'email.changed', ip);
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
      const user = email ? userByEmail(email) : undefined;
      const ok = await verifyPassword(typeof password === 'string' ? password : '', user ? String(user.password_hash) : DUMMY_HASH);
      if (!user || !ok) throw new AppError(401, 'AUTH_INVALID_CREDENTIALS');
      if (user.status !== 'active') throw new AppError(403, 'ACCOUNT_SUSPENDED');
      if (!user.email_verified_at) throw new AppError(403, 'EMAIL_NOT_VERIFIED');
      return user;
    },

    /** Forgot password (FR-5.10): a link by mail, the same answer for every e-mail. */
    forgotPassword(emailInput: unknown, ip: string): void {
      const email = normalizeEmail(emailInput);
      const user = email ? userByEmail(email) : undefined;
      if (!user || user.status !== 'active') return;
      const token = issueToken(String(user.id), 'reset_password', RESET_TTL);
      mailer.enqueue(String(user.email), 'reset_password', String(user.locale), { link: link('/reset-password', token) });
      audit(String(user.id), 'password.reset_requested', ip);
    },

    /** Sets a new password from a reset link; every device is signed out. */
    async resetPassword(token: unknown, password: unknown, ip: string): Promise<void> {
      const pw = typeof password === 'string' ? password : '';
      const hash = await hashPassword(pw.length ? pw : 'x');
      tx(db, () => {
        const t = consumeToken(token, ['reset_password']);
        const user = userById(String(t.user_id));
        if (!user || user.status !== 'active') throw new AppError(400, 'TOKEN_INVALID');
        const problem = passwordProblem(pw, String(user.email));
        if (problem) {
          // Weak password: the link stays usable for another try.
          db.prepare('UPDATE email_tokens SET used_at = NULL WHERE id = ?').run(t.id);
          throw new AppError(400, 'PASSWORD_WEAK', { new_password: problem });
        }
        const now = nowIso();
        // Opening the link proves the address, so it also confirms the e-mail.
        db.prepare('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(hash, now, now, user.id);
        revokeSessions(String(user.id));
        mailer.enqueue(String(user.email), 'password_changed', String(user.locale));
        audit(String(user.id), 'password.reset', ip);
      });
    },

    async changePassword(userId: string, current: string, next: string, keepSessionId: string, ip: string): Promise<void> {
      const user = userById(userId)!;
      if (!(await verifyPassword(String(current ?? ''), String(user.password_hash)))) {
        throw new AppError(400, 'PASSWORD_WRONG_CURRENT', { current_password: 'wrong' });
      }
      weak(next, String(user.email), 'new_password');
      const hash = await hashPassword(next);
      tx(db, () => {
        db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), userId);
        revokeSessions(userId, keepSessionId); // every other device is signed out
        mailer.enqueue(String(user.email), 'password_changed', String(user.locale));
        audit(userId, 'password.changed', ip);
      });
    },

    /** FR-5.11: takes effect once the new address is confirmed. The answer never says whether it is taken. */
    async requestEmailChange(userId: string, newEmailInput: unknown, password: unknown, ip: string): Promise<void> {
      const user = userById(userId)!;
      const newEmail = normalizeEmail(newEmailInput);
      if (!newEmail) throw new AppError(400, 'VALIDATION_FAILED', { new_email: 'invalid' });
      if (!(await verifyPassword(typeof password === 'string' ? password : '', String(user.password_hash)))) {
        throw new AppError(400, 'PASSWORD_WRONG_CURRENT', { password: 'wrong' });
      }
      if (newEmail === user.email) throw new AppError(400, 'VALIDATION_FAILED', { new_email: 'same' });
      audit(userId, 'email.change_requested', ip);
      if (userByEmail(newEmail)) return;
      const token = issueToken(userId, 'change_email', VERIFY_TTL, newEmail);
      mailer.enqueue(newEmail, 'change_email', String(user.locale), { link: link('/verify-email', token) });
    },

    /** FR-5.12: removes the account and all its data, after checking the password. */
    async deleteAccount(userId: string, password: unknown, ip: string): Promise<void> {
      const user = userById(userId)!;
      if (!(await verifyPassword(typeof password === 'string' ? password : '', String(user.password_hash)))) {
        throw new AppError(400, 'PASSWORD_WRONG_CURRENT', { password: 'wrong' });
      }
      purgeUser(userId);
      mailer.enqueue(String(user.email), 'account_deleted', String(user.locale));
      audit(userId, 'account.deleted', ip);
    },

    /** clientId: set when the session belongs to another app signed in through note_me (SSO). */
    createSession(userId: string, deviceLabel: string, ip: string | null = null, clientId: string | null = null): { token: string; session: Session } {
      const user = userById(userId)!;
      const label = deviceLabel.slice(0, 200);
      // A sign-in from a device this account has not used before is reported by mail.
      const hadSessions = db.prepare('SELECT 1 FROM sessions WHERE user_id = ? LIMIT 1').get(userId);
      const knownDevice = db.prepare('SELECT 1 FROM sessions WHERE user_id = ? AND device_label = ? LIMIT 1').get(userId, label);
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
      db.prepare(
        'INSERT INTO sessions (id, user_id, token_hash, device_label, created_at, last_used_at, expires_at, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(session.id, userId, sha256(token), label, session.created_at, session.last_used_at, session.expires_at, clientId);
      if (hadSessions && !knownDevice) {
        mailer.enqueue(String(user.email), 'new_device', String(user.locale), { device: label, time: session.created_at });
      }
      audit(userId, clientId ? `sso.login:${clientId}` : 'login', ip, label);
      return { token, session };
    },

    /** Validates a token and slides its expiry forward (at most once a minute). */
    validateSession(token: string | undefined): Session | null {
      if (!token) return null;
      // Sessions of other apps (SSO) have no usable token here; they are checked by id.
      return checkSession(
        db.prepare(`SELECT s.*, u.status, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.client_id IS NULL`).get(sha256(token)) as Row | undefined,
      );
    },

    /** Checks the session another app holds (SSO) by its id, with the same rules and sliding expiry. */
    validateClientSession(id: string, clientId: string): Session | null {
      return checkSession(
        db.prepare(`SELECT s.*, u.status, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.client_id = ?`).get(id, clientId) as Row | undefined,
      );
    },

    listSessions(userId: string): Omit<Session, 'user_id'>[] {
      return db
        .prepare(
          'SELECT id, device_label, created_at, last_used_at, expires_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC',
        )
        .all(userId, nowIso()) as unknown as Omit<Session, 'user_id'>[];
    },

    revokeSession(userId: string, id: string): boolean {
      return Number(db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(nowIso(), id, userId).changes) > 0;
    },

    revokeOtherSessions(userId: string, keepId: string): number {
      return revokeSessions(userId, keepId);
    },

    me(userId: string): Me {
      const u = userById(userId)!;
      return {
        id: String(u.id),
        email: String(u.email),
        display_name: String(u.display_name),
        locale: String(u.locale),
        settings: JSON.parse(String(u.settings || '{}')),
      };
    },

    locale(userId: string): string {
      const r = db.prepare('SELECT locale FROM users WHERE id = ?').get(userId) as Row | undefined;
      return String(r?.locale ?? 'th');
    },

    updateProfile(userId: string, patch: { display_name?: unknown }): void {
      if (typeof patch.display_name !== 'string' || patch.display_name.length > 80) {
        throw new AppError(400, 'VALIDATION_FAILED', { display_name: 'invalid' });
      }
      db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?').run(patch.display_name.trim(), nowIso(), userId);
    },

    updateSettings(userId: string, patch: { locale?: unknown; settings?: unknown }): void {
      const fields: Record<string, string> = {};
      if (patch.locale !== undefined && patch.locale !== 'th' && patch.locale !== 'en') fields.locale = 'invalid';
      if (patch.settings !== undefined && (typeof patch.settings !== 'object' || patch.settings === null || Array.isArray(patch.settings)))
        fields.settings = 'invalid';
      if (patch.settings !== undefined && JSON.stringify(patch.settings).length > 20_000) fields.settings = 'too_large';
      if (Object.keys(fields).length) throw new AppError(400, 'VALIDATION_FAILED', fields);
      const cur = service.me(userId);
      const locale = (patch.locale as string | undefined) ?? cur.locale;
      const settings = patch.settings ? { ...cur.settings, ...(patch.settings as object) } : cur.settings;
      db.prepare('UPDATE users SET locale = ?, settings = ?, updated_at = ? WHERE id = ?').run(locale, JSON.stringify(settings), nowIso(), userId);
    },

    /** Scheduled cleanup: old sessions, attempts, tokens, and accounts never confirmed. */
    cleanup(now = new Date()): string {
      const iso = now.toISOString();
      const old = new Date(now.getTime() - 30 * DAY).toISOString();
      const s = db.prepare('DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)').run(iso, old).changes;
      const a = db.prepare('DELETE FROM auth_attempts WHERE attempted_at < ?').run(new Date(now.getTime() - 2 * DAY).toISOString()).changes;
      const t = db.prepare('DELETE FROM email_tokens WHERE expires_at < ?').run(old).changes;
      const stale = db
        .prepare('SELECT id FROM users WHERE email_verified_at IS NULL AND created_at < ?')
        .all(new Date(now.getTime() - opts.unverifiedDays * DAY).toISOString()) as Row[];
      for (const u of stale) {
        purgeUser(String(u.id));
        audit(String(u.id), 'account.unverified_removed');
      }
      db.prepare('DELETE FROM audit_log WHERE created_at < ?').run(new Date(now.getTime() - 365 * DAY).toISOString());
      return `sessions=${s} attempts=${a} tokens=${t} unverified=${stale.length}`;
    },

    // ---- Administration, used by the CLI only (FR-5.13) ----

    /** Creates a confirmed account directly (e.g. the first account when sign-up is closed). */
    async adminCreateUser(emailInput: string, password: string, locale: 'th' | 'en' = 'th'): Promise<string> {
      const email = normalizeEmail(emailInput);
      if (!email) throw new AppError(400, 'VALIDATION_FAILED', { email: 'invalid' });
      if (userByEmail(email)) throw new AppError(409, 'USER_EXISTS');
      weak(password, email);
      const u = await insertUser(email, password, locale, '', true);
      audit(String(u.id), 'admin.user_created');
      return String(u.id);
    },

    listUsers(): Row[] {
      return db
        .prepare(
          `SELECT u.id, u.email, u.display_name, u.status, u.email_verified_at, u.created_at,
                  (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id) notes,
                  (SELECT MAX(last_used_at) FROM sessions s WHERE s.user_id = u.id) last_seen
           FROM users u ORDER BY u.created_at`,
        )
        .all() as Row[];
    },

    findUser(emailInput: string): Row {
      const email = normalizeEmail(emailInput) ?? String(emailInput).trim().toLowerCase();
      const u = userByEmail(email);
      if (!u) throw new AppError(404, 'NOT_FOUND');
      return u;
    },

    setStatus(emailInput: string, status: 'active' | 'suspended'): void {
      const u = service.findUser(emailInput);
      tx(db, () => {
        db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), u.id);
        if (status === 'suspended') revokeSessions(String(u.id));
        audit(String(u.id), `admin.${status}`);
      });
    },

    async adminResetPassword(emailInput: string, password: string): Promise<void> {
      const u = service.findUser(emailInput);
      weak(password, String(u.email));
      const hash = await hashPassword(password);
      tx(db, () => {
        db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), u.id);
        revokeSessions(String(u.id));
        audit(String(u.id), 'admin.password_reset');
      });
    },

    adminSetEmail(oldEmail: string, newEmailInput: string): void {
      const u = service.findUser(oldEmail);
      const email = normalizeEmail(newEmailInput);
      if (!email) throw new AppError(400, 'VALIDATION_FAILED', { email: 'invalid' });
      if (userByEmail(email)) throw new AppError(409, 'USER_EXISTS');
      db.prepare('UPDATE users SET email = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(email, nowIso(), nowIso(), u.id);
      audit(String(u.id), 'admin.email_changed');
    },

    adminDeleteUser(emailInput: string): void {
      const u = service.findUser(emailInput);
      purgeUser(String(u.id));
      audit(String(u.id), 'admin.user_deleted');
    },

    /** Invite codes for REGISTRATION_MODE=invite: single use, with an expiry. */
    createInvite(days = 7): { code: string; expires_at: string } {
      const code = crypto.randomBytes(9).toString('base64url');
      const now = Date.now();
      const expires_at = new Date(now + days * DAY).toISOString();
      db.prepare('INSERT INTO invites (code_hash, created_at, expires_at) VALUES (?, ?, ?)').run(sha256(code), new Date(now).toISOString(), expires_at);
      return { code, expires_at };
    },
  };
  return service;
}

export type AuthService = ReturnType<typeof createAuthService>;
