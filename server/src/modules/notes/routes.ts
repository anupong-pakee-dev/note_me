import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../core/errors.ts';
import { ID_RE } from '../../../../shared/model.ts';
import { keyBetween } from '../../../../shared/position.ts';
import type { AppContext } from '../../context.ts';

function idParam(params: unknown): string {
  const id = (params as { id?: string }).id ?? '';
  if (!ID_RE.test(id)) throw new AppError(404, 'NOT_FOUND');
  return id;
}

function rejectIfFailed(r: { status: string; error?: string }): void {
  if (r.status === 'rejected') throw new AppError(r.error === 'NOT_FOUND' ? 404 : 400, r.error ?? 'VALIDATION_FAILED');
}

export function notesRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Every handler works on the signed-in user's data only.
  const scoped = (req: FastifyRequest) => ctx.notes.forUser(req.session!.user_id);

  app.get('/notes', async (req) => {
    const notes = scoped(req);
    const q = req.query as { status?: string; cursor?: string; limit?: string };
    const status = q.status === 'inbox' ? 'inbox' : 'active';
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), 500);
    return notes.list(status, Math.max(Number(q.cursor ?? 0) || 0, 0), limit);
  });

  app.post('/notes', async (req, reply) => {
    const notes = scoped(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof b.id === 'string' ? b.id : crypto.randomUUID();
    if (!ID_RE.test(id)) throw new AppError(400, 'VALIDATION_FAILED', { id: 'invalid' });
    const { id: _ignored, ...changes } = b;
    await notes.apply({ table: 'notes', op: 'upsert', id, changes });
    reply.code(201);
    return notes.getNote(id);
  });

  app.get('/notes/:id', async (req) => scoped(req).getNote(idParam(req.params)));

  app.patch('/notes/:id', async (req) => {
    const notes = scoped(req);
    const id = idParam(req.params);
    await notes.getNote(id);
    const { kind, base_version, ...changes } = (req.body ?? {}) as Record<string, unknown>;
    if (kind !== undefined) {
      if (kind !== 'note' && kind !== 'todo') throw new AppError(400, 'VALIDATION_FAILED', { kind: 'invalid' });
      await notes.setKind(id, kind);
    }
    if (Object.keys(changes).length) {
      const r = await notes.apply({ table: 'notes', op: 'upsert', id, changes, base_version: typeof base_version === 'number' ? base_version : null });
      rejectIfFailed(r);
      return { ...await notes.getNote(id), conflict_copy_id: r.conflict_copy_id ?? null };
    }
    return notes.getNote(id);
  });

  app.post('/notes/:id/move', async (req) => {
    const notes = scoped(req);
    const b = (req.body ?? {}) as { after_id?: string | null; before_id?: string | null };
    return notes.move(idParam(req.params), b.after_id ?? null, b.before_id ?? null);
  });

  app.delete('/notes/:id', async (req) => {
    const notes = scoped(req);
    const id = idParam(req.params);
    await notes.getNote(id);
    await notes.apply({ table: 'notes', op: 'upsert', id, changes: { deleted_at: new Date().toISOString() } });
    return { ok: true };
  });

  app.post('/notes/:id/items', async (req, reply) => {
    const notes = scoped(req);
    const noteId = idParam(req.params);
    const note = await notes.getNote(noteId);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof b.id === 'string' ? b.id : crypto.randomUUID();
    if (!ID_RE.test(id)) throw new AppError(400, 'VALIDATION_FAILED', { id: 'invalid' });
    const last = note.items.reduce<string | null>((max, i) => (max === null || i.position > max ? i.position : max), null);
    const changes = { position: keyBetween(last, null), ...b, note_id: noteId };
    delete (changes as Record<string, unknown>).id;
    rejectIfFailed(await notes.apply({ table: 'items', op: 'upsert', id, changes }));
    reply.code(201);
    return notes.getItem(id);
  });

  app.patch('/items/:id', async (req) => {
    const notes = scoped(req);
    const id = idParam(req.params);
    await notes.getItem(id);
    const { base_version, note_id: _n, ...changes } = (req.body ?? {}) as Record<string, unknown>;
    const r = await notes.apply({ table: 'items', op: 'upsert', id, changes, base_version: typeof base_version === 'number' ? base_version : null });
    rejectIfFailed(r);
    return { ...await notes.getItem(id), conflict_copy_id: r.conflict_copy_id ?? null };
  });

  app.post('/items/:id/move', async (req) => {
    const notes = scoped(req);
    const b = (req.body ?? {}) as { after_id?: string | null; before_id?: string | null };
    return notes.moveItem(idParam(req.params), b.after_id ?? null, b.before_id ?? null);
  });

  app.delete('/items/:id', async (req) => {
    const notes = scoped(req);
    const id = idParam(req.params);
    await notes.getItem(id);
    await notes.apply({ table: 'items', op: 'upsert', id, changes: { deleted_at: new Date().toISOString() } });
    return { ok: true };
  });

  // Capture: one call, straight into the inbox (FR-4).
  app.post('/capture', async (req, reply) => {
    const notes = scoped(req);
    const b = (req.body ?? {}) as { id?: unknown; text?: unknown };
    const id = typeof b.id === 'string' ? b.id : crypto.randomUUID();
    if (!ID_RE.test(id)) throw new AppError(400, 'VALIDATION_FAILED', { id: 'invalid' });
    reply.code(201);
    return notes.capture(id, String(b.text ?? ''));
  });

  // Trash (E)
  app.get('/trash', async (req) => ({ notes: await scoped(req).listTrash() }));

  app.post('/trash/:id/restore', async (req) => {
    const notes = scoped(req);
    const id = idParam(req.params);
    const n = await notes.getNote(id);
    if (!n.deleted_at) throw new AppError(409, 'NOT_IN_TRASH');
    await notes.apply({ table: 'notes', op: 'upsert', id, changes: { deleted_at: null } });
    return notes.getNote(id);
  });

  app.delete('/trash/:id', async (req) => {
    const notes = scoped(req);
    const id = idParam(req.params);
    await notes.getNote(id);
    await notes.apply({ table: 'notes', op: 'purge', id });
    return { ok: true };
  });

  app.delete('/trash', async (req) => ({ purged: await scoped(req).emptyTrash() }));
}
