import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.ts';

export function searchRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/search', async (req) => {
    const q = req.query as { q?: string; include_trash?: string };
    const results = await ctx.search!.search(req.session!.user_id, String(q.q ?? '').slice(0, 500), q.include_trash === 'true' || q.include_trash === '1');
    return { results };
  });
}
