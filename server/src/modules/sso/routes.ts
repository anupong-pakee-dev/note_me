import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../context.ts';
import { checkPassword, deviceFromUserAgent } from '../auth/routes.ts';

/** Called by the other app's server with its client secret, not by a browser session. */
export const PUBLIC_SSO_PATHS = ['/sso/token', '/sso/login', '/sso/session', '/sso/revoke', '/sso/notes'];

const bodyOf = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;

export function ssoRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { sso } = ctx;

  // From the signed-in note_me page (session cookie + CSRF header).
  app.post('/sso/authorize', async (req) =>
    sso.authorize(req.session!.user_id, bodyOf(req), deviceFromUserAgent(String(req.headers['user-agent'] ?? ''))),
  );

  app.post('/sso/token', async (req) => sso.token(bodyOf(req), req.ip));
  // The app's own sign-in page: its server passes on the e-mail and password the person typed there.
  app.post('/sso/login', async (req, reply) => {
    const b = bodyOf(req);
    sso.requireClient(b);
    // The caller is the app's server, so throttle by the person's address, which it reports.
    const ip = typeof b.ip === 'string' && isIP(b.ip) ? b.ip : req.ip;
    const userId = await checkPassword(ctx, reply, ip, b.email, b.password);
    return sso.startSession(userId, typeof b.user_agent === 'string' ? deviceFromUserAgent(b.user_agent) : '', ip);
  });
  app.post('/sso/session', async (req) => sso.session(bodyOf(req)));
  app.post('/sso/notes', async (req, reply) => {
    reply.code(201);
    return sso.createNote(bodyOf(req));
  });
  app.post('/sso/revoke', async (req) => {
    await sso.revoke(bodyOf(req));
    return { ok: true };
  });
}
