import type { FastifyInstance } from 'fastify';
import type { LinkedService } from './service.ts';

/**
 * For the signed-in note_me page: what the budget app has attached to a note, and
 * adding an entry or a savings deposit from it. Each add is a separate request the
 * person confirms in a form; nothing is sent to the budget app on its own.
 */
export function linkedRoutes(app: FastifyInstance, linked: LinkedService): void {
  const uid = (req: { session: { user_id: string } | null }) => req.session!.user_id;

  app.get('/linked', async (req) => linked.linksFor(uid(req), (req.query as { note_id?: string }).note_id));
  app.get('/linked/goals', async (req) => linked.goals(uid(req)));

  app.post('/linked/entries', async (req, reply) => {
    const r = await linked.addEntry(uid(req), (req.body ?? {}) as Record<string, unknown>);
    reply.code(201);
    return r;
  });

  app.post('/linked/deposits', async (req, reply) => {
    const r = await linked.addDeposit(uid(req), (req.body ?? {}) as Record<string, unknown>);
    reply.code(201);
    return r;
  });
}
