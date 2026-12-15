import type { FastifyInstance } from 'fastify';
import type { LinkedService } from './service.ts';

/** For the signed-in note_me page: the budget entries attached to a note, and adding one. */
export function linkedRoutes(app: FastifyInstance, linked: LinkedService): void {
  app.get('/linked/entries', async (req) => linked.entriesFor(req.session!.user_id, (req.query as { note_id?: string }).note_id));

  app.post('/linked/entries', async (req, reply) => {
    const r = await linked.addEntry(req.session!.user_id, (req.body ?? {}) as Record<string, unknown>);
    reply.code(201);
    return r;
  });
}
