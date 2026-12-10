import crypto from 'node:crypto';
import { type DB, type Row, nextSeq, nowIso, tx } from '../../db/index.ts';
import { AppError } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import {
  ID_RE, LIMITS, STATE_FIELDS, TEXT_FIELDS,
  type Mutation, type MutationResult, type Note, type PullResponse, type TableName, type TodoItem,
} from '../../../../shared/model.ts';
import { isValidPosition, keyBetween, keysBetween } from '../../../../shared/position.ts';
import { bodyToItems, itemsToBody } from '../../../../shared/convert.ts';

const DAY = 86_400_000;

export function rowToNote(r: Row): Note {
  return {
    id: String(r.id),
    kind: r.kind,
    title: String(r.title),
    body: String(r.body),
    status: r.status,
    position: String(r.position),
    meta: JSON.parse(String(r.meta || '{}')),
    version: Number(r.version),
    server_seq: Number(r.server_seq),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    deleted_at: r.deleted_at == null ? null : String(r.deleted_at),
  };
}

export function rowToItem(r: Row): TodoItem {
  return {
    id: String(r.id),
    note_id: String(r.note_id),
    text: String(r.text),
    done: Number(r.done) === 1,
    done_at: r.done_at == null ? null : String(r.done_at),
    position: String(r.position),
    version: Number(r.version),
    server_seq: Number(r.server_seq),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    deleted_at: r.deleted_at == null ? null : String(r.deleted_at),
  };
}

const isIso = (v: unknown) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates and keeps only the fields a client may write. */
function cleanNoteChanges(ch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const bad: Record<string, string> = {};
  for (const [k, v] of Object.entries(ch)) {
    switch (k) {
      case 'title':
        if (typeof v !== 'string' || v.length > LIMITS.titleMax) bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'body':
        if (typeof v !== 'string' || Buffer.byteLength(v) > LIMITS.bodyMaxBytes) bad[k] = 'too_large_or_invalid';
        else out[k] = v;
        break;
      case 'kind':
        if (v !== 'note' && v !== 'todo') bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'status':
        if (v !== 'inbox' && v !== 'active') bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'position':
        if (!isValidPosition(v)) bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'meta':
        if (!isPlainObject(v) || JSON.stringify(v).length > LIMITS.metaMaxBytes) bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'deleted_at':
      case 'created_at':
        if (v !== null && !isIso(v)) bad[k] = 'invalid';
        else out[k] = v;
        break;
    }
  }
  if (Object.keys(bad).length) throw new AppError(400, 'VALIDATION_FAILED', bad);
  return out;
}

function cleanItemChanges(ch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const bad: Record<string, string> = {};
  for (const [k, v] of Object.entries(ch)) {
    switch (k) {
      case 'note_id':
        if (typeof v !== 'string' || !ID_RE.test(v)) bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'text':
        if (typeof v !== 'string' || v.length > LIMITS.itemTextMax) bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'done':
        if (typeof v !== 'boolean') bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'position':
        if (!isValidPosition(v)) bad[k] = 'invalid';
        else out[k] = v;
        break;
      case 'done_at':
      case 'deleted_at':
      case 'created_at':
        if (v !== null && !isIso(v)) bad[k] = 'invalid';
        else out[k] = v;
        break;
    }
  }
  if (Object.keys(bad).length) throw new AppError(400, 'VALIDATION_FAILED', bad);
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface NotesOptions {
  locale: (userId: string) => string;
  trashDays: number;
  quota: { notes: number; bytes: number };
}

/**
 * Every operation runs through forUser(userId): the user id comes from the
 * session and every query is filtered by it (the user scope guard, section 3).
 * A record of another user behaves exactly like one that does not exist.
 */
export function createNotesService(db: DB, events: EventBus, opts: NotesOptions) {
  function forUser(uid: string) {
    if (!uid) throw new Error('user id required');
    const getNoteRow = (id: string) => db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(id, uid) as Row | undefined;
    const getItemRow = (id: string) => db.prepare('SELECT * FROM todo_items WHERE id = ? AND user_id = ?').get(id, uid) as Row | undefined;
    const locale = () => opts.locale(uid);

    /** A client-made id that another user already has is refused without saying so. */
    function assertIdFree(table: 'notes' | 'todo_items', id: string): void {
      if (db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw new AppError(404, 'NOT_FOUND');
    }

    /** Per-user quota (NFR-9). */
    function checkQuota(addNotes: number, addBytes: number): void {
      if (addNotes > 0) {
        const n = Number((db.prepare('SELECT COUNT(*) n FROM notes WHERE user_id = ?').get(uid) as Row).n);
        if (n + addNotes > opts.quota.notes) throw new AppError(403, 'QUOTA_EXCEEDED');
      }
      if (addBytes > 0) {
        const used = Number(
          (db
            .prepare(
              `SELECT COALESCE((SELECT SUM(length(CAST(title AS BLOB)) + length(CAST(body AS BLOB))) FROM notes WHERE user_id = ?1), 0)
                    + COALESCE((SELECT SUM(length(CAST(text AS BLOB))) FROM todo_items WHERE user_id = ?1), 0) b`,
            )
            .get(uid) as Row).b,
        );
        if (used + addBytes > opts.quota.bytes) throw new AppError(403, 'QUOTA_EXCEEDED');
      }
    }

    function topPosition(): string {
      const r = db.prepare("SELECT MIN(position) p FROM notes WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL").get(uid) as Row;
      return keyBetween(null, (r?.p as string | null) ?? null);
    }

    function positionAfterNote(n: Row): string {
      const next = db
        .prepare('SELECT position FROM notes WHERE user_id = ? AND status = ? AND deleted_at IS NULL AND position > ? ORDER BY position LIMIT 1')
        .get(uid, n.status, n.position) as Row | undefined;
      return keyBetween(String(n.position), (next?.position as string | undefined) ?? null);
    }

    function positionAfterItem(it: Row): string {
      const next = db
        .prepare('SELECT position FROM todo_items WHERE note_id = ? AND deleted_at IS NULL AND position > ? ORDER BY position LIMIT 1')
        .get(it.note_id, it.position) as Row | undefined;
      return keyBetween(String(it.position), (next?.position as string | undefined) ?? null);
    }

    function writeNote(id: string, fields: Record<string, unknown>, now: string): number {
      const sets = Object.keys(fields).map((k) => `${k} = ?`);
      const vals = Object.values(fields).map((v) => (isPlainObject(v) ? JSON.stringify(v) : (v as any)));
      if (typeof fields.body === 'string' || typeof fields.title === 'string') {
        const old = getNoteRow(id);
        const size = (r: Record<string, unknown>) => Buffer.byteLength(String(r.body ?? '')) + Buffer.byteLength(String(r.title ?? ''));
        const merged = { title: fields.title ?? old?.title, body: fields.body ?? old?.body };
        checkQuota(0, size(merged) - (old ? size(old) : 0));
      }
      const seq = nextSeq(db);
      const r = db
        .prepare(`UPDATE notes SET ${[...sets, 'version = version + 1', 'server_seq = ?', 'updated_at = ?'].join(', ')} WHERE id = ? AND user_id = ? RETURNING version`)
        .get(...vals, seq, now, id, uid) as Row;
      events.emit('note.changed', { id });
      return Number(r.version);
    }

    function insertNote(n: Omit<Note, 'version' | 'server_seq'>): void {
      checkQuota(1, Buffer.byteLength(n.title) + Buffer.byteLength(n.body));
      db.prepare(
        `INSERT INTO notes (id, user_id, kind, title, body, status, position, meta, version, server_seq, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(n.id, uid, n.kind, n.title, n.body, n.status, n.position, JSON.stringify(n.meta), nextSeq(db), n.created_at, n.updated_at, n.deleted_at);
      events.emit('note.changed', { id: n.id });
    }

    function insertItem(it: Omit<TodoItem, 'version' | 'server_seq'>): void {
      const count = db.prepare('SELECT COUNT(*) n FROM todo_items WHERE note_id = ? AND deleted_at IS NULL').get(it.note_id) as Row;
      if (Number(count.n) >= LIMITS.itemsPerNote) throw new AppError(400, 'VALIDATION_FAILED', { items: 'too_many' });
      checkQuota(0, Buffer.byteLength(it.text));
      db.prepare(
        `INSERT INTO todo_items (id, user_id, note_id, text, done, done_at, position, version, server_seq, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(it.id, uid, it.note_id, it.text, it.done ? 1 : 0, it.done_at, it.position, nextSeq(db), it.created_at, it.updated_at, it.deleted_at);
      events.emit('note.changed', { id: it.note_id });
    }

    function writeItem(row: Row, fields: Record<string, unknown>, now: string): number {
      const sets = Object.keys(fields).map((k) => `${k} = ?`);
      const vals = Object.values(fields).map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : (v as any)));
      if (typeof fields.text === 'string') checkQuota(0, Buffer.byteLength(fields.text) - Buffer.byteLength(String(row.text ?? '')));
      const r = db
        .prepare(`UPDATE todo_items SET ${[...sets, 'version = version + 1', 'server_seq = ?', 'updated_at = ?'].join(', ')} WHERE id = ? AND user_id = ? RETURNING version`)
        .get(...vals, nextSeq(db), now, row.id, uid) as Row;
      events.emit('note.changed', { id: String(row.note_id) });
      if (fields.done === true) events.emit('item.completed', { id: String(row.id), note_id: String(row.note_id) });
      return Number(r.version);
    }

    /** An edit on a note in the trash brings it back, so no text is lost (5.3). */
    function restoreIfDeleted(noteId: string, now: string): void {
      const n = getNoteRow(noteId);
      if (n?.deleted_at) writeNote(noteId, { deleted_at: null }, now);
    }

    /** Text field conflicts: the server value changed since this device last saw it. */
    function conflictingFields(table: TableName, m: Mutation, existing: Row, ch: Record<string, unknown>): { changed: string[]; conflicts: string[] } {
      const changed = TEXT_FIELDS[table].filter((f) => f in ch && ch[f] !== existing[f]);
      const conflicts = changed.filter((f) => {
        if (m.base && f in m.base) return existing[f] !== m.base[f];
        if (m.base_version != null) return m.base_version !== Number(existing.version);
        return false;
      });
      return { changed, conflicts };
    }

    function upsertNote(m: Mutation, now: string): Omit<MutationResult, 'mid'> {
      const existing = getNoteRow(m.id);
      const ch = cleanNoteChanges(m.changes ?? {});
      if (!existing) {
        assertIdFree('notes', m.id);
        const status = (ch.status as Note['status']) ?? 'active';
        insertNote({
          id: m.id,
          kind: (ch.kind as Note['kind']) ?? 'note',
          title: (ch.title as string) ?? '',
          body: (ch.body as string) ?? '',
          status,
          position: (ch.position as string) ?? topPosition(),
          meta: (ch.meta as Record<string, unknown>) ?? {},
          created_at: (ch.created_at as string) ?? now,
          updated_at: now,
          deleted_at: (ch.deleted_at as string | null) ?? null,
        });
        return { status: 'applied', version: 1 };
      }

      const { changed, conflicts } = conflictingFields('notes', m, existing, ch);
      const update: Record<string, unknown> = {};
      for (const f of changed) if (!conflicts.includes(f)) update[f] = ch[f];
      for (const f of STATE_FIELDS.notes) {
        if (!(f in ch)) continue;
        const cur = f === 'meta' ? JSON.parse(String(existing.meta)) : existing[f];
        if (!same(cur, ch[f])) update[f] = ch[f]; // last write wins
      }
      if (existing.deleted_at && !('deleted_at' in ch) && changed.length) update.deleted_at = null;

      let conflict_copy_id: string | undefined;
      if (conflicts.length) {
        // Keep the server's text and save this device's text as a new note.
        conflict_copy_id = crypto.randomUUID();
        const suffix = locale() === 'en' ? ' (conflict copy)' : ' (สำเนาขัดแย้ง)';
        const title = (conflicts.includes('title') ? (ch.title as string) : String(existing.title)) || '';
        insertNote({
          id: conflict_copy_id,
          kind: 'note',
          title: (title || (locale() === 'en' ? 'Note' : 'โน้ต')) + suffix,
          body: conflicts.includes('body') ? (ch.body as string) : String(existing.body),
          status: existing.status,
          position: positionAfterNote(existing),
          meta: {},
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      }

      const version = Object.keys(update).length ? writeNote(m.id, update, now) : Number(existing.version);
      return { status: conflicts.length ? 'conflict' : 'applied', version, conflict_copy_id };
    }

    function upsertItem(m: Mutation, now: string): Omit<MutationResult, 'mid'> {
      const existing = getItemRow(m.id);
      const ch = cleanItemChanges(m.changes ?? {});
      if (!existing) {
        assertIdFree('todo_items', m.id);
        const noteId = ch.note_id as string | undefined;
        if (!noteId || !getNoteRow(noteId)) throw new AppError(404, 'NOT_FOUND', { note_id: 'not_found' });
        const done = (ch.done as boolean) ?? false;
        insertItem({
          id: m.id,
          note_id: noteId,
          text: (ch.text as string) ?? '',
          done,
          done_at: done ? ((ch.done_at as string | null) ?? now) : null,
          position: (ch.position as string) ?? keyBetween(null, null),
          created_at: (ch.created_at as string) ?? now,
          updated_at: now,
          deleted_at: (ch.deleted_at as string | null) ?? null,
        });
        if (!ch.deleted_at) restoreIfDeleted(noteId, now);
        return { status: 'applied', version: 1 };
      }

      const { changed, conflicts } = conflictingFields('items', m, existing, ch);
      const update: Record<string, unknown> = {};
      for (const f of changed) if (!conflicts.includes(f)) update[f] = ch[f];
      for (const f of STATE_FIELDS.items) {
        if (!(f in ch)) continue;
        const cur = f === 'done' ? Number(existing.done) === 1 : existing[f];
        if (!same(cur, ch[f])) update[f] = ch[f];
      }
      if ('done' in update && !('done_at' in ch)) update.done_at = update.done ? now : null;
      if (existing.deleted_at && !('deleted_at' in ch) && changed.length) update.deleted_at = null;

      let conflict_copy_id: string | undefined;
      if (conflicts.length) {
        // Keep both texts: this device's text becomes a new item right below.
        conflict_copy_id = crypto.randomUUID();
        insertItem({
          id: conflict_copy_id,
          note_id: String(existing.note_id),
          text: ch.text as string,
          done: false,
          done_at: null,
          position: positionAfterItem(existing),
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      }
      if (changed.length) restoreIfDeleted(String(existing.note_id), now);
      const version = Object.keys(update).length ? writeItem(existing, update, now) : Number(existing.version);
      return { status: conflicts.length ? 'conflict' : 'applied', version, conflict_copy_id };
    }

    function tombstone(table: TableName, id: string, seq: number, now: string): void {
      db.prepare('INSERT OR REPLACE INTO tombstones (tbl, id, user_id, server_seq, purged_at) VALUES (?, ?, ?, ?, ?)').run(table, id, uid, seq, now);
    }

    function purgeNote(id: string, now: string, requireTrash = true): void {
      const n = getNoteRow(id);
      if (!n) return; // already gone: purging twice is fine
      if (requireTrash && !n.deleted_at) throw new AppError(409, 'NOT_IN_TRASH');
      const seq = nextSeq(db);
      for (const it of db.prepare('SELECT id FROM todo_items WHERE note_id = ? AND user_id = ?').all(id, uid) as Row[]) tombstone('items', String(it.id), seq, now);
      db.prepare('DELETE FROM todo_items WHERE note_id = ? AND user_id = ?').run(id, uid);
      db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(id, uid);
      tombstone('notes', id, seq, now);
      events.emit('note.purged', { id });
    }

    function purgeItem(id: string, now: string): void {
      const it = getItemRow(id);
      if (!it) return;
      db.prepare('DELETE FROM todo_items WHERE id = ? AND user_id = ?').run(id, uid);
      tombstone('items', id, nextSeq(db), now);
      events.emit('note.changed', { id: String(it.note_id) });
    }

    function applyMutation(m: Mutation, now: string): MutationResult {
      if (!m || typeof m !== 'object') throw new AppError(400, 'VALIDATION_FAILED', { mutation: 'invalid' });
      if (typeof m.id !== 'string' || !ID_RE.test(m.id)) throw new AppError(400, 'VALIDATION_FAILED', { id: 'invalid' });
      if (m.table !== 'notes' && m.table !== 'items') throw new AppError(400, 'VALIDATION_FAILED', { table: 'invalid' });
      if (m.changes !== undefined && !isPlainObject(m.changes)) throw new AppError(400, 'VALIDATION_FAILED', { changes: 'invalid' });
      if (m.base !== undefined && !isPlainObject(m.base)) throw new AppError(400, 'VALIDATION_FAILED', { base: 'invalid' });
      if (m.op === 'purge') {
        if (m.table === 'notes') purgeNote(m.id, now);
        else purgeItem(m.id, now);
        return { mid: m.mid, status: 'applied' };
      }
      if (m.op !== 'upsert') throw new AppError(400, 'VALIDATION_FAILED', { op: 'invalid' });
      const r = m.table === 'notes' ? upsertNote(m, now) : upsertItem(m, now);
      return { mid: m.mid, ...r };
    }

    const service = {
      userId: uid,
      topPosition,
      purgeNote,
      purgeItem,

      /**
       * Applies queued changes in order. Each mutation id is recorded, so the
       * same batch sent twice gives the same result and no duplicates.
       */
      push(mutations: Mutation[]): MutationResult[] {
        if (!Array.isArray(mutations)) throw new AppError(400, 'VALIDATION_FAILED', { mutations: 'invalid' });
        if (mutations.length > LIMITS.pushBatchMax) throw new AppError(413, 'PAYLOAD_TOO_LARGE');
        return tx(db, () => {
          const results: MutationResult[] = [];
          for (const m of mutations) {
            const mid = (m as Mutation | null)?.mid;
            if (typeof mid !== 'string' || !ID_RE.test(mid)) {
              results.push({ mid: String(mid ?? ''), status: 'rejected', error: 'VALIDATION_FAILED' });
              continue;
            }
            const prev = db.prepare('SELECT result FROM applied_mutations WHERE user_id = ? AND mid = ?').get(uid, mid) as Row | undefined;
            if (prev) {
              results.push(JSON.parse(String(prev.result)));
              continue;
            }
            const now = nowIso();
            let res: MutationResult;
            try {
              res = tx(db, () => applyMutation(m, now));
            } catch (err) {
              if (!(err instanceof AppError)) throw err;
              res = { mid, status: 'rejected', error: err.code };
            }
            db.prepare('INSERT INTO applied_mutations (user_id, mid, result, applied_at) VALUES (?, ?, ?, ?)').run(uid, mid, JSON.stringify(res), now);
            results.push(res);
          }
          return results;
        });
      },

      /** Applies one change for the REST endpoints; validation errors become HTTP errors. */
      apply(m: Omit<Mutation, 'mid'> & { mid?: string }): MutationResult {
        const now = nowIso();
        return tx(db, () => applyMutation({ ...m, mid: m.mid ?? crypto.randomUUID() } as Mutation, now));
      },

      /** Everything changed after `cursor` (including tombstones), in pages. */
      pull(cursor: number, limit = LIMITS.pullPageSize): PullResponse {
        const c = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;
        const max = Number((db.prepare('SELECT seq FROM sync_counter WHERE id = 1').get() as Row).seq);
        const boundary = db
          .prepare(
            `SELECT seq FROM (
               SELECT server_seq seq FROM notes WHERE user_id = ?1 AND server_seq > ?2
               UNION ALL SELECT server_seq FROM todo_items WHERE user_id = ?1 AND server_seq > ?2
               UNION ALL SELECT server_seq FROM tombstones WHERE user_id = ?1 AND server_seq > ?2
             ) ORDER BY seq LIMIT 1 OFFSET ?3`,
          )
          .get(uid, c, limit - 1) as Row | undefined;
        const upper = boundary ? Number(boundary.seq) : max;
        const notes = (db.prepare('SELECT * FROM notes WHERE user_id = ? AND server_seq > ? AND server_seq <= ? ORDER BY server_seq').all(uid, c, upper) as Row[]).map(rowToNote);
        const items = (db.prepare('SELECT * FROM todo_items WHERE user_id = ? AND server_seq > ? AND server_seq <= ? ORDER BY server_seq').all(uid, c, upper) as Row[]).map(rowToItem);
        const purged = (db.prepare('SELECT tbl, id FROM tombstones WHERE user_id = ? AND server_seq > ? AND server_seq <= ?').all(uid, c, upper) as Row[]).map((r) => ({
          table: r.tbl as TableName,
          id: String(r.id),
        }));
        return { notes, items, purged, cursor: upper, has_more: upper < max };
      },

      getNote(id: string): Note & { items: TodoItem[] } {
        const n = getNoteRow(id);
        if (!n) throw new AppError(404, 'NOT_FOUND');
        const items = (db.prepare('SELECT * FROM todo_items WHERE note_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY done, position, id').all(id, uid) as Row[]).map(rowToItem);
        return { ...rowToNote(n), items };
      },

      getItem(id: string): TodoItem {
        const r = getItemRow(id);
        if (!r) throw new AppError(404, 'NOT_FOUND');
        return rowToItem(r);
      },

      list(status: 'inbox' | 'active', offset: number, limit: number): { notes: (Note & { progress: { done: number; total: number } })[]; next_cursor: string | null } {
        const order = status === 'inbox' ? 'created_at DESC, id' : 'position, id';
        const rows = db
          .prepare(`SELECT * FROM notes WHERE user_id = ? AND status = ? AND deleted_at IS NULL ORDER BY ${order} LIMIT ? OFFSET ?`)
          .all(uid, status, limit + 1, offset) as Row[];
        const page = rows.slice(0, limit).map((r) => {
          const p = db.prepare('SELECT COUNT(*) total, COALESCE(SUM(done), 0) done FROM todo_items WHERE note_id = ? AND deleted_at IS NULL').get(r.id) as Row;
          return { ...rowToNote(r), progress: { done: Number(p.done), total: Number(p.total) } };
        });
        return { notes: page, next_cursor: rows.length > limit ? String(offset + limit) : null };
      },

      /** Quick capture into the inbox; resending the same id is harmless. */
      capture(id: string, text: string): Note {
        if (typeof text !== 'string' || !text.trim()) throw new AppError(400, 'VALIDATION_FAILED', { text: 'required' });
        if (!getNoteRow(id)) service.apply({ table: 'notes', op: 'upsert', id, changes: { kind: 'note', status: 'inbox', body: text } });
        return service.getNote(id);
      },

      /** Moves a note between two neighbours (after_id above it, before_id below it). */
      move(id: string, afterId: string | null, beforeId: string | null): Note {
        const n = getNoteRow(id);
        if (!n) throw new AppError(404, 'NOT_FOUND');
        const a = afterId ? getNoteRow(afterId) : undefined;
        const b = beforeId ? getNoteRow(beforeId) : undefined;
        if ((afterId && !a) || (beforeId && !b)) throw new AppError(400, 'VALIDATION_FAILED', { neighbour: 'not_found' });
        const position = keyBetween((a?.position as string) ?? null, (b?.position as string) ?? null);
        service.apply({ table: 'notes', op: 'upsert', id, changes: { position } });
        return rowToNote(getNoteRow(id)!);
      },

      moveItem(id: string, afterId: string | null, beforeId: string | null): TodoItem {
        const it = getItemRow(id);
        if (!it) throw new AppError(404, 'NOT_FOUND');
        const a = afterId ? getItemRow(afterId) : undefined;
        const b = beforeId ? getItemRow(beforeId) : undefined;
        const position = keyBetween((a?.position as string) ?? null, (b?.position as string) ?? null);
        service.apply({ table: 'items', op: 'upsert', id, changes: { position } });
        return rowToItem(getItemRow(id)!);
      },

      /** Switches note <-> to-do without losing content (FR-2.6). */
      setKind(id: string, kind: 'note' | 'todo'): void {
        const n = getNoteRow(id);
        if (!n) throw new AppError(404, 'NOT_FOUND');
        if (n.kind === kind) return;
        tx(db, () => {
          const now = nowIso();
          if (kind === 'todo') {
            const parsed = bodyToItems(String(n.body));
            const last = db.prepare('SELECT MAX(position) p FROM todo_items WHERE note_id = ? AND deleted_at IS NULL').get(id) as Row;
            const keys = keysBetween((last?.p as string | null) ?? null, null, parsed.length);
            parsed.forEach((p, i) =>
              insertItem({ id: crypto.randomUUID(), note_id: id, text: p.text, done: p.done, done_at: p.done ? now : null, position: keys[i]!, created_at: now, updated_at: now, deleted_at: null }),
            );
            writeNote(id, { kind: 'todo', body: '' }, now);
          } else {
            const items = db.prepare('SELECT * FROM todo_items WHERE note_id = ? AND deleted_at IS NULL ORDER BY position, id').all(id) as Row[];
            const body = itemsToBody(items.map((r) => ({ text: String(r.text), done: Number(r.done) === 1 })));
            for (const it of items) writeItem(it, { deleted_at: now }, now);
            writeNote(id, { kind: 'note', body }, now);
          }
        });
      },

      listTrash(): (Note & { purge_at: string })[] {
        return (db.prepare('SELECT * FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC').all(uid) as Row[]).map((r) => ({
          ...rowToNote(r),
          purge_at: new Date(Date.parse(String(r.deleted_at)) + opts.trashDays * DAY).toISOString(),
        }));
      },

      emptyTrash(): number {
        return tx(db, () => {
          const ids = (db.prepare('SELECT id FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL').all(uid) as Row[]).map((r) => String(r.id));
          const now = nowIso();
          for (const id of ids) purgeNote(id, now);
          return ids.length;
        });
      },

    };
    return service;
  }

  return {
    forUser,

    /** Scheduled, for every user: trash older than trashDays is deleted for good (FR-7.4). */
    purgeExpired(now = new Date()): string {
      const cutoff = new Date(now.getTime() - opts.trashDays * DAY).toISOString();
      return tx(db, () => {
        const ts = now.toISOString();
        const notes = db.prepare('SELECT id, user_id FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(cutoff) as Row[];
        for (const r of notes) forUser(String(r.user_id)).purgeNote(String(r.id), ts);
        const items = db.prepare('SELECT id, user_id FROM todo_items WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(cutoff) as Row[];
        for (const r of items) forUser(String(r.user_id)).purgeItem(String(r.id), ts);
        db.prepare('DELETE FROM applied_mutations WHERE applied_at < ?').run(new Date(now.getTime() - 90 * DAY).toISOString());
        return `notes=${notes.length} items=${items.length}`;
      });
    },
  };
}

export type NotesService = ReturnType<typeof createNotesService>;
export type UserNotes = ReturnType<NotesService['forUser']>;
