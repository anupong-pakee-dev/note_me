import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.ts';

export function dataRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { data } = ctx;

  app.get('/data/export', async (req, reply) => {
    const q = req.query as { format?: string };
    const day = new Date().toISOString().slice(0, 10);
    if (q.format === 'markdown') {
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="notes-${day}.zip"`);
      return Buffer.from(await data.exportMarkdownZip(req.session!.user_id));
    }
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="notes-${day}.json"`);
    return JSON.stringify(await data.exportJson(req.session!.user_id), null, 2);
  });

  app.post('/data/import', { bodyLimit: 100 * 1024 * 1024 }, async (req) => data.importJson(req.session!.user_id, req.body));
}
