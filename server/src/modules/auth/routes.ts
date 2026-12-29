import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../core/errors.ts';
import type { AppContext } from '../../context.ts';
import { isLocale, localeFromHeader } from '../../core/locale.ts';

export const SESSION_COOKIE = 'sid';

/** Endpoints reachable without a session (section 6, "Auth (public)"). */
export const PUBLIC_AUTH_PATHS = [
  '/auth/config',
  '/auth/register',
  '/auth/verify-email',
  '/auth/resend-verification',
  '/auth/login',
  '/auth/forgot-password',
  '/auth/reset-password',
];

export function deviceFromUserAgent(ua: string): string {
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [browser, os].filter(Boolean).join(' · ') || 'Unknown device';
}

function throttled(reply: FastifyReply, waitMs: number): never {
  const seconds = Math.ceil(waitMs / 1000);
  reply.header('Retry-After', String(seconds));
  throw new AppError(429, 'AUTH_RATE_LIMITED', {}, { retry_after: seconds });
}

const bodyOf = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;
const requestLocale = (req: FastifyRequest, b: Record<string, unknown>) =>
  isLocale(b.locale) ? b.locale : localeFromHeader(req.headers['accept-language']);

/** Cloudflare Turnstile check, only when it is configured (section 9). */
async function checkCaptcha(ctx: AppContext, token: unknown, ip: string): Promise<void> {
  const { config } = ctx;
  if (!config.turnstileSecret || config.features.captcha === false) return;
  if (typeof token !== 'string' || !token) throw new AppError(400, 'CAPTCHA_FAILED');
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: config.turnstileSecret, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as { success?: boolean };
    if (!data.success) throw new Error('rejected');
  } catch {
    throw new AppError(400, 'CAPTCHA_FAILED');
  }
}

/** Checks an e-mail and password, throttled by address and e-mail. Also used for the sign-in page of the linked app (SSO). */
export async function checkPassword(ctx: AppContext, reply: FastifyReply, ip: string, emailInput: unknown, password: unknown): Promise<string> {
  const { auth, rateLimiter } = ctx;
  const email = auth.normalizeEmail(emailInput);
  const wait = await rateLimiter.loginRetryAfterMs(ip, email);
  if (wait > 0) throttled(reply, wait);
  let user;
  try {
    user = await auth.login(emailInput, password);
  } catch (err) {
    // Unconfirmed or suspended means the password was right: not a failure to throttle.
    const passwordWasRight = err instanceof AppError && err.status === 403;
    await rateLimiter.record('login', ip, email, passwordWasRight);
    if (!passwordWasRight) await auth.audit(null, 'login.failed', ip);
    throw err;
  }
  await rateLimiter.record('login', ip, email, true);
  return String(user.id);
}

/** Signs this browser in, with a fresh session every time (no session fixation). */
export async function signInBrowser({ auth, config }: AppContext, req: FastifyRequest, reply: FastifyReply, userId: string, label?: unknown) {
  const old = req.cookies[SESSION_COOKIE];
  if (old) {
    const s = await auth.validateSession(old);
    if (s) await auth.revokeSession(s.user_id, s.id);
  }
  const deviceLabel = typeof label === 'string' && label.trim() ? label.trim() : deviceFromUserAgent(String(req.headers['user-agent'] ?? ''));
  const { token, session } = await auth.createSession(userId, deviceLabel, req.ip);
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'strict',
    maxAge: config.sessionDays * 86_400,
  });
  return { session: { id: session.id, device_label: session.device_label }, user: await auth.me(userId) };
}

export function authRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { auth, rateLimiter, config } = ctx;

  // ---- Public ----

  app.get('/auth/config', async () => ({
    registration: config.registrationMode,
    captcha_site_key: config.turnstileSecret && config.features.captcha !== false ? (config.turnstileSiteKey ?? null) : null,
    // The app that signs in with note_me accounts (SSO), for the app switcher.
    linked_app: config.sso ? { name: config.sso.clientName, url: config.sso.clientUrl } : null,
  }));

  app.post('/auth/register', async (req, reply) => {
    const b = bodyOf(req);
    const email = auth.normalizeEmail(b.email);
    const wait = await rateLimiter.retryAfterMs('register', req.ip, email);
    if (wait > 0) throttled(reply, wait);
    await checkCaptcha(ctx, b.captcha_token, req.ip);
    // Counted once the request is valid: that is when a password is hashed and a mail is sent.
    await auth.register({ ...b, email: b.email, password: b.password, locale: requestLocale(req, b) }, req.ip);
    await rateLimiter.record('register', req.ip, email, true);
    reply.code(202);
    return { ok: true };
  });

  app.post('/auth/resend-verification', async (req, reply) => {
    const email = auth.normalizeEmail(bodyOf(req).email);
    const wait = await rateLimiter.retryAfterMs('resend', req.ip, email);
    if (wait > 0) throttled(reply, wait);
    await rateLimiter.record('resend', req.ip, email, true);
    await auth.resendVerification(email);
    reply.code(202);
    return { ok: true };
  });

  app.post('/auth/verify-email', async (req, reply) => {
    const b = bodyOf(req);
    const userId = await auth.confirmEmail(b.token, req.ip);
    return signInBrowser(ctx, req, reply, userId, b.device_label);
  });

  app.post('/auth/login', async (req, reply) => {
    const b = bodyOf(req);
    return signInBrowser(ctx, req, reply, await checkPassword(ctx, reply, req.ip, b.email, b.password), b.device_label);
  });

  app.post('/auth/forgot-password', async (req, reply) => {
    const email = auth.normalizeEmail(bodyOf(req).email);
    const wait = await rateLimiter.retryAfterMs('forgot', req.ip, email);
    if (wait > 0) throttled(reply, wait);
    await rateLimiter.record('forgot', req.ip, email, true);
    await auth.forgotPassword(email, req.ip);
    reply.code(202);
    return { ok: true };
  });

  app.post('/auth/reset-password', async (req, reply) => {
    const b = bodyOf(req);
    // Guessing tokens is pointless (256 bits), but the endpoint is throttled like the others.
    const wait = await rateLimiter.retryAfterMs('forgot', req.ip, null);
    if (wait > 0) throttled(reply, wait);
    await auth.resetPassword(b.token, b.new_password, req.ip);
    return { ok: true };
  });

  // ---- Signed in ----

  app.post('/auth/logout', async (req, reply) => {
    await auth.revokeSession(req.session!.user_id, req.session!.id);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/account/me', async (req) => ({ session_id: req.session!.id, ...await auth.me(req.session!.user_id) }));

  app.patch('/account/profile', async (req) => {
    await auth.updateProfile(req.session!.user_id, bodyOf(req));
    return auth.me(req.session!.user_id);
  });

  app.patch('/account/settings', async (req) => {
    await auth.updateSettings(req.session!.user_id, bodyOf(req));
    return auth.me(req.session!.user_id);
  });

  app.post('/account/change-password', async (req) => {
    const b = bodyOf(req);
    await auth.changePassword(req.session!.user_id, String(b.current_password ?? ''), String(b.new_password ?? ''), req.session!.id, req.ip);
    return { ok: true };
  });

  app.post('/account/change-email', async (req, reply) => {
    const b = bodyOf(req);
    await auth.requestEmailChange(req.session!.user_id, b.new_email, b.password, req.ip);
    reply.code(202);
    return { ok: true };
  });

  app.get('/account/sessions', async (req) => ({
    sessions: (await auth.listSessions(req.session!.user_id)).map((s) => ({ ...s, current: s.id === req.session!.id })),
  }));

  app.delete('/account/sessions/:id', async (req) => {
    const { id } = req.params as { id: string };
    if (!await auth.revokeSession(req.session!.user_id, id)) throw new AppError(404, 'NOT_FOUND');
    return { ok: true };
  });

  /** Signs out every other device (the current one stays signed in). */
  app.delete('/account/sessions', async (req) => ({ revoked: await auth.revokeOtherSessions(req.session!.user_id, req.session!.id) }));

  app.delete('/account', async (req, reply) => {
    await auth.deleteAccount(req.session!.user_id, bodyOf(req).password, req.ip);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
