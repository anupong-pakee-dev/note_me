import crypto from 'node:crypto';
import { type DB, type Row, nowIso } from '../../db/index.ts';
import { AppError } from '../../core/errors.ts';
import type { SsoClient } from '../../config.ts';
import type { AuthService } from '../auth/service.ts';
import type { NotesService } from '../notes/service.ts';
import { LIMITS } from '../../../../shared/model.ts';
import { keysBetween } from '../../../../shared/position.ts';

const MAX_ITEMS = 120;

// Single sign-on for one other app (authorization code flow with PKCE).
//
//   1. The app sends the browser to /sso/authorize?client_id&redirect_uri&state&code_challenge
//   2. The note_me page (signed in, or after signing in) asks POST /api/v1/sso/authorize
//      and moves the browser to redirect_uri?code&state
//   3. The app's server trades the code at POST /api/v1/sso/token (client secret + PKCE
//      verifier) and gets the person's account plus a session id of its own
//   4. The app's server checks that session from time to time (POST /api/v1/sso/session)
//      and ends it on sign-out (POST /api/v1/sso/revoke)
//
// Or without leaving the app: its own sign-in page takes the e-mail and password, and its
// server sends them to POST /api/v1/sso/login, which answers like step 3.

const CODE_TTL_MS = 60_000;

const sha256hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sha256b64url = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');
const str = (v: unknown) => (typeof v === 'string' ? v : '');

export interface SsoUser {
  id: string;
  email: string;
  email_verified: true;
  display_name: string;
  locale: string;
}

export function createSsoService(db: DB, auth: AuthService, client: SsoClient | null, notes: NotesService) {
  function knownClient(id: unknown): SsoClient {
    if (!client || id !== client.clientId) throw new AppError(400, 'SSO_CLIENT_INVALID');
    return client;
  }

  /** Server-to-server calls prove themselves with the client secret (compared in constant time). */
  function authenticate(id: unknown, secret: unknown): SsoClient {
    if (!client || id !== client.clientId) throw new AppError(401, 'SSO_CLIENT_INVALID');
    const given = crypto.createHash('sha256').update(str(secret)).digest();
    const expected = crypto.createHash('sha256').update(client.clientSecret).digest();
    if (!crypto.timingSafeEqual(given, expected)) throw new AppError(401, 'SSO_CLIENT_INVALID');
    return client;
  }

  async function profile(userId: string): Promise<SsoUser> {
    const me = await auth.me(userId);
    return { id: me.id, email: me.email, email_verified: true, display_name: me.display_name, locale: me.locale };
  }

  /** A session for the app itself, listed with the person's devices. */
  async function startSession(c: SsoClient, userId: string, deviceLabel: string, ip: string): Promise<{ session_id: string; expires_at: string; user: SsoUser }> {
    const label = [c.clientName, deviceLabel].filter(Boolean).join(' · ');
    const { session } = await auth.createSession(userId, label, ip, c.clientId);
    return { session_id: session.id, expires_at: session.expires_at, user: await profile(userId) };
  }

  return {
    enabled: () => client !== null,

    /** Throws unless the call carries the app's id and secret. */
    requireClient(input: Record<string, unknown>): void {
      authenticate(input.client_id, input.client_secret);
    },

    /** After the person's password was checked for the app's own sign-in page. */
    startSession(userId: string, deviceLabel: string, ip: string) {
      if (!client) throw new AppError(401, 'SSO_CLIENT_INVALID');
      return startSession(client, userId, deviceLabel, ip);
    },

    /** Step 2: called by the signed-in note_me page. Returns where to send the browser. */
    async authorize(userId: string, input: Record<string, unknown>, deviceLabel: string): Promise<{ redirect: string; client_name: string }> {
      const c = knownClient(input.client_id);
      const redirectUri = str(input.redirect_uri);
      if (!c.redirectUris.includes(redirectUri)) throw new AppError(400, 'SSO_REDIRECT_INVALID');
      const state = str(input.state);
      const challenge = str(input.code_challenge);
      const fields: Record<string, string> = {};
      if (state.length < 16 || state.length > 256) fields.state = 'invalid';
      if (input.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) fields.code_challenge = 'invalid';
      if (Object.keys(fields).length) throw new AppError(400, 'VALIDATION_FAILED', fields);

      const code = crypto.randomBytes(32).toString('base64url');
      const now = Date.now();
      await db.prepare('DELETE FROM sso_codes WHERE expires_at < ?').run(new Date(now - 86_400_000).toISOString());
      await db.prepare(
        `INSERT INTO sso_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, device_label, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(sha256hex(code), c.clientId, userId, redirectUri, challenge, deviceLabel.slice(0, 150), new Date(now).toISOString(), new Date(now + CODE_TTL_MS).toISOString());

      const url = new URL(redirectUri);
      url.searchParams.set('code', code);
      url.searchParams.set('state', state);
      return { redirect: url.toString(), client_name: c.clientName };
    },

    /** Step 3: one use only, within a minute, from the same client, with the matching PKCE verifier. */
    async token(input: Record<string, unknown>, ip: string): Promise<{ session_id: string; expires_at: string; user: SsoUser }> {
      const c = authenticate(input.client_id, input.client_secret);
      const code = str(input.code);
      const row =
        code.length >= 20 && code.length <= 200
          ? await db.prepare('UPDATE sso_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING *').get(nowIso(), sha256hex(code))
          : undefined;
      if (
        !row ||
        row.client_id !== c.clientId ||
        row.redirect_uri !== str(input.redirect_uri) ||
        Date.parse(String(row.expires_at)) <= Date.now() ||
        sha256b64url(str(input.code_verifier)) !== row.code_challenge
      ) {
        throw new AppError(400, 'SSO_CODE_INVALID');
      }
      const user = await db.prepare('SELECT status, email_verified_at FROM users WHERE id = ?').get(row.user_id) as Row | undefined;
      if (!user || user.status !== 'active' || !user.email_verified_at) throw new AppError(400, 'SSO_CODE_INVALID');

      return startSession(c, String(row.user_id), String(row.device_label), ip);
    },

    /** Step 4: is the app's session still good? Also slides its expiry and returns the current account details. */
    async session(input: Record<string, unknown>): Promise<{ active: false } | { active: true; expires_at: string; user: SsoUser }> {
      const c = authenticate(input.client_id, input.client_secret);
      const s = await auth.validateClientSession(str(input.session_id), c.clientId);
      return s ? { active: true, expires_at: s.expires_at, user: await profile(s.user_id) } : { active: false };
    },

    /**
     * The app attaches a new note to one of its records (e.g. a budget entry), or makes
     * a to-do list (kind "todo" with items, e.g. a savings goal's months); returns the note id.
     */
    async createNote(input: Record<string, unknown>): Promise<{ note_id: string }> {
      const c = authenticate(input.client_id, input.client_secret);
      const s = await auth.validateClientSession(str(input.session_id), c.clientId);
      if (!s) throw new AppError(401, 'AUTH_REQUIRED');
      const title = str(input.title).trim().slice(0, LIMITS.titleMax);
      const body = str(input.body);
      if (Buffer.byteLength(body) > 100_000) throw new AppError(400, 'VALIDATION_FAILED', { body: 'too_large_or_invalid' });
      const todo = input.kind === 'todo';
      const items = todo && Array.isArray(input.items) ? input.items : [];
      if (todo && (items.length > MAX_ITEMS || items.some((t) => typeof t !== 'string' || t.length > LIMITS.itemTextMax))) {
        throw new AppError(400, 'VALIDATION_FAILED', { items: 'invalid' });
      }
      const id = crypto.randomUUID();
      const scoped = notes.forUser(s.user_id);
      const r = await scoped.apply({ table: 'notes', op: 'upsert', id, changes: { kind: todo ? 'todo' : 'note', status: 'active', title, body: todo ? '' : body } });
      if (r.status === 'rejected') throw new AppError(r.error === 'QUOTA_EXCEEDED' ? 403 : 400, r.error ?? 'VALIDATION_FAILED');
      const positions = keysBetween(null, null, items.length);
      for (const [i, text] of items.entries()) {
        await scoped.apply({ table: 'items', op: 'upsert', id: crypto.randomUUID(), changes: { note_id: id, text: String(text), position: positions[i] } });
      }
      return { note_id: id };
    },

    /** The app signed the person out: end its session here too. */
    async revoke(input: Record<string, unknown>): Promise<void> {
      const c = authenticate(input.client_id, input.client_secret);
      const row = await db.prepare('SELECT user_id FROM sessions WHERE id = ? AND client_id = ?').get(str(input.session_id), c.clientId) as Row | undefined;
      if (row) await auth.revokeSession(String(row.user_id), str(input.session_id));
    },
  };
}

export type SsoService = ReturnType<typeof createSsoService>;
