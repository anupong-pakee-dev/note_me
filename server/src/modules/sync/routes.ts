import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.ts';

// Generic sync protocol: "table + id + changes". New tables join sync by
// being handled in the notes service, without a new protocol.
export function syncRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/sync/push', { bodyLimit: 60 * 1024 * 1024 }, async (req) => {
    const b = (req.body ?? {}) as { mutations?: unknown };
    return { results: await ctx.notes.forUser(req.session!.user_id).push(b.mutations as never) };
  });

  app.get('/sync/pull', async (req) => {
    const q = req.query as { cursor?: string };
    return ctx.notes.forUser(req.session!.user_id).pull(Number(q.cursor ?? 0));
  });
}
