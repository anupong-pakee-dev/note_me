import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import { AppError, errorBody } from './core/errors.ts';
import type { AppContext } from './context.ts';
import type { Session } from './modules/auth/service.ts';
import { PUBLIC_AUTH_PATHS, SESSION_COOKIE, authRoutes } from './modules/auth/routes.ts';
import { notesRoutes } from './modules/notes/routes.ts';
import { syncRoutes } from './modules/sync/routes.ts';
import { searchRoutes } from './modules/search/routes.ts';
import { dataRoutes } from './modules/data/routes.ts';
import { PUBLIC_SSO_PATHS, ssoRoutes } from './modules/sso/routes.ts';
import { linkedRoutes } from './modules/linked/routes.ts';
import { CRON_PATH, cronRoutes } from './modules/cron/routes.ts';
import { localeFromHeader } from './core/locale.ts';

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
}

export const API_PREFIX = '/api/v1';
/** Every state-changing request must carry this header (CSRF defence with SameSite=Strict). */
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'note-me';

const PUBLIC_ROUTES = new Set([...PUBLIC_AUTH_PATHS, ...PUBLIC_SSO_PATHS, CRON_PATH].map((p) => API_PREFIX + p));

// Cloudflare Turnstile (optional bot check on sign-up) needs its script and frame.
const TURNSTILE = 'https://challenges.cloudflare.com';
const csp = (captcha: boolean) => [
  "default-src 'self'",
  `script-src 'self'${captcha ? ' ' + TURNSTILE : ''}`,
  ...(captcha ? [`frame-src ${TURNSTILE}`] : []),
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

async function requestLocale(req: FastifyRequest, ctx: AppContext): Promise<string> {
  // Error pages use this too, so it must not fail when the database is away.
  if (req.session) return ctx.auth.locale(req.session.user_id).catch(() => 'th');
  return localeFromHeader(req.headers['accept-language']);
}

export async function buildApp(ctx: AppContext, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const { config } = ctx;
  const CSP = csp(!!config.turnstileSecret && config.features.captcha !== false);
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: config.trustProxy,
    bodyLimit: 4 * 1024 * 1024,
  });

  await app.register(cookie);
  app.decorateRequest('session', null);

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (config.cookieSecure) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  // CSRF + authentication for the whole API: only the auth endpoints are public.
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers[CSRF_HEADER] !== CSRF_VALUE) {
      throw new AppError(403, 'CSRF_HEADER_MISSING');
    }
    const route = req.url.split('?')[0]!;
    if (PUBLIC_ROUTES.has(route)) return;
    req.session = await ctx.auth.validateSession(req.cookies[SESSION_COOKIE]);
    if (!req.session) throw new AppError(401, 'AUTH_REQUIRED');
  });

  app.setErrorHandler(async (err: any, req, reply) => {
    const locale = await requestLocale(req, ctx);
    if (err instanceof AppError) {
      return reply.code(err.status).send(errorBody(err.code, locale, err.fields, err.extra));
    }
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.code(413).send(errorBody('PAYLOAD_TOO_LARGE', locale));
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send(errorBody('VALIDATION_FAILED', locale));
    }
    req.log.error(err);
    if (!opts.logger) console.error(err);
    return reply.code(500).send(errorBody('INTERNAL', locale));
  });

  await app.register(
    async (api) => {
      authRoutes(api, ctx);
      notesRoutes(api, ctx);
      syncRoutes(api, ctx);
      if (ctx.search) searchRoutes(api, ctx);
      if (config.features.data !== false) dataRoutes(api, ctx);
      if (config.sso) ssoRoutes(api, ctx);
      if (ctx.linked) linkedRoutes(api, ctx.linked);
      if (config.cronSecret) cronRoutes(api, ctx, config.cronSecret);
    },
    { prefix: API_PREFIX },
  );

  // The built PWA, served from the same origin as the API (on Vercel the platform serves it).
  const webDist = config.webDist;
  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    const { default: fastifyStatic } = await import('@fastify/static');
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      setHeaders(res, filePath) {
        const name = path.basename(filePath);
        if (name === 'sw.js' || name === 'index.html' || name.endsWith('.webmanifest') || name === 'registerSW.js') {
          res.header('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
    app.get('/*', async (req, reply) => {
      if (req.url.startsWith('/api/')) throw new AppError(404, 'NOT_FOUND');
      const rel = decodeURIComponent(req.url.split('?')[0]!).replace(/^\/+/, '');
      const file = path.resolve(webDist, rel);
      if (rel && file.startsWith(webDist + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return reply.sendFile(rel);
      }
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }

  app.setNotFoundHandler(async (req, reply) => {
    return reply.code(404).send(errorBody('NOT_FOUND', await requestLocale(req, ctx)));
  });

  return app;
}
