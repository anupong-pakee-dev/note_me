import crypto from 'node:crypto';
import { type DB, type Row, lockUser, nextSeq, nowIso, tx } from '../../db/index.ts';
import { AppError } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import {
  ID_RE, LIMITS, STATE_FIELDS, TEXT_FIELDS,
  type Mutation, type MutationResult, type Note, type PullResponse, type TableName, type TodoItem,
} from '../../../../shared/model.ts';
import { isValidPosition, keyBetween, keysBetween } from '../../../../shared/position.ts';
import { bodyToItems, itemsToBody } from '../../../../shared/convert.ts';
import { type Locale, toLocale } from '../../core/locale.ts';

/** The name of a note made from text that two devices changed at once. */
const COPY_WORDS: Record<Locale, { untitled: string; suffix: string }> = {
  th: { untitled: 'โน้ต', suffix: ' (สำเนาขัดแย้ง)' },
  en: { untitled: 'Note', suffix: ' (conflict copy)' },
  ja: { untitled: 'ノート', suffix: '（競合コピー）' },
};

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
  locale: (userId: string) => Promise<string>;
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
    const getNoteRow = async (id: string) => await db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(id, uid) as Row | undefined;
    const getItemRow = async (id: string) => await db.prepare('SELECT * FROM todo_items WHERE id = ? AND user_id = ?').get(id, uid) as Row | undefined;
    const locale = () => opts.locale(uid);

    /** A transaction that has this user's notes to itself. */
    const write = <T>(fn: () => Promise<T>): Promise<T> =>
      tx(db, async () => {
        if (!(await lockUser(db, uid))) throw new AppError(404, 'NOT_FOUND'); // the account was just deleted
        return fn();
      });

    /** A client-made id that another user already has is refused without saying so. */
    async function assertIdFree(table: 'notes' | 'todo_items', id: string): Promise<void> {
      if (await db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw new AppError(404, 'NOT_FOUND');
    }

    /** Per-user quota (NFR-9). */
    async function checkQuota(addNotes: number, addBytes: number): Promise<void> {
      if (addNotes > 0) {
        const n = Number((await db.prepare('SELECT COUNT(*) n FROM notes WHERE user_id = ?').get(uid) as Row).n);
        if (n + addNotes > opts.quota.notes) throw new AppError(403, 'QUOTA_EXCEEDED');
      }
      if (addBytes > 0) {
        const used = Number(
          (await db
            .prepare(
              `SELECT COALESCE((SELECT SUM(octet_length(title) + octet_length(body)) FROM notes WHERE user_id = ?1), 0)
                    + COALESCE((SELECT SUM(octet_length(text)) FROM todo_items WHERE user_id = ?1), 0) b`,
            )
            .get(uid) as Row).b,
        );
        if (used + addBytes > opts.quota.bytes) throw new AppError(403, 'QUOTA_EXCEEDED');
      }
    }

    async function topPosition(): Promise<string> {
      const r = await db.prepare("SELECT MIN(position) p FROM notes WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL").get(uid) as Row;
      return keyBetween(null, (r?.p as string | null) ?? null);
    }

    async function positionAfterNote(n: Row): Promise<string> {
      const next = await db
        .prepare('SELECT position FROM notes WHERE user_id = ? AND status = ? AND deleted_at IS NULL AND position > ? ORDER BY position LIMIT 1')
        .get(uid, n.status, n.position) as Row | undefined;
      return keyBetween(String(n.position), (next?.position as string | undefined) ?? null);
    }

    async function positionAfterItem(it: Row): Promise<string> {
      const next = await db
        .prepare('SELECT position FROM todo_items WHERE note_id = ? AND deleted_at IS NULL AND position > ? ORDER BY position LIMIT 1')
        .get(it.note_id, it.position) as Row | undefined;
      return keyBetween(String(it.position), (next?.position as string | undefined) ?? null);
    }

    async function writeNote(id: string, fields: Record<string, unknown>, now: string): Promise<number> {
      const sets = Object.keys(fields).map((k) => `${k} = ?`);
      const vals = Object.values(fields).map((v) => (isPlainObject(v) ? JSON.stringify(v) : (v as any)));
      if (typeof fields.body === 'string' || typeof fields.title === 'string') {
        const old = await getNoteRow(id);
        const size = (r: Record<string, unknown>) => Buffer.byteLength(String(r.body ?? '')) + Buffer.byteLength(String(r.title ?? ''));
        const merged = { title: fields.title ?? old?.title, body: fields.body ?? old?.body };
        await checkQuota(0, size(merged) - (old ? size(old) : 0));
      }
      const seq = await nextSeq(db, uid);
      const r = await db
        .prepare(`UPDATE notes SET ${[...sets, 'version = version + 1', 'server_seq = ?', 'updated_at = ?'].join(', ')} WHERE id = ? AND user_id = ? RETURNING version`)
        .get(...vals, seq, now, id, uid) as Row;
      events.emit('note.changed', { id });
      return Number(r.version);
    }

    async function insertNote(n: Omit<Note, 'version' | 'server_seq'>): Promise<void> {
      await checkQuota(1, Buffer.byteLength(n.title) + Buffer.byteLength(n.body));
      await db.prepare(
        `INSERT INTO notes (id, user_id, kind, title, body, status, position, meta, version, server_seq, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(n.id, uid, n.kind, n.title, n.body, n.status, n.position, JSON.stringify(n.meta), await nextSeq(db, uid), n.created_at, n.updated_at, n.deleted_at);
      events.emit('note.changed', { id: n.id });
    }

    async function insertItem(it: Omit<TodoItem, 'version' | 'server_seq'>): Promise<void> {
      const count = await db.prepare('SELECT COUNT(*) n FROM todo_items WHERE note_id = ? AND deleted_at IS NULL').get(it.note_id) as Row;
      if (Number(count.n) >= LIMITS.itemsPerNote) throw new AppError(400, 'VALIDATION_FAILED', { items: 'too_many' });
      await checkQuota(0, Buffer.byteLength(it.text));
      await db.prepare(
        `INSERT INTO todo_items (id, user_id, note_id, text, done, done_at, position, version, server_seq, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(it.id, uid, it.note_id, it.text, it.done ? 1 : 0, it.done_at, it.position, await nextSeq(db, uid), it.created_at, it.updated_at, it.deleted_at);
      events.emit('note.changed', { id: it.note_id });
    }

    async function writeItem(row: Row, fields: Record<string, unknown>, now: string): Promise<number> {
      const sets = Object.keys(fields).map((k) => `${k} = ?`);
      const vals = Object.values(fields).map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : (v as any)));
      if (typeof fields.text === 'string') await checkQuota(0, Buffer.byteLength(fields.text) - Buffer.byteLength(String(row.text ?? '')));
      const r = await db
        .prepare(`UPDATE todo_items SET ${[...sets, 'version = version + 1', 'server_seq = ?', 'updated_at = ?'].join(', ')} WHERE id = ? AND user_id = ? RETURNING version`)
        .get(...vals, await nextSeq(db, uid), now, row.id, uid) as Row;
      events.emit('note.changed', { id: String(row.note_id) });
      if (fields.done === true) events.emit('item.completed', { id: String(row.id), note_id: String(row.note_id) });
      return Number(r.version);
    }

    /** An edit on a note in the trash brings it back, so no text is lost (5.3). */
    async function restoreIfDeleted(noteId: string, now: string): Promise<void> {
      const n = await getNoteRow(noteId);
      if (n?.deleted_at) await writeNote(noteId, { deleted_at: null }, now);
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

    async function upsertNote(m: Mutation, now: string): Promise<Omit<MutationResult, 'mid'>> {
      const existing = await getNoteRow(m.id);
      const ch = cleanNoteChanges(m.changes ?? {});
      if (!existing) {
        await assertIdFree('notes', m.id);
        const status = (ch.status as Note['status']) ?? 'active';
        await insertNote({
          id: m.id,
          kind: (ch.kind as Note['kind']) ?? 'note',
          title: (ch.title as string) ?? '',
          body: (ch.body as string) ?? '',
          status,
          position: (ch.position as string) ?? await topPosition(),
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
        const words = COPY_WORDS[toLocale(await locale())];
        const title = (conflicts.includes('title') ? (ch.title as string) : String(existing.title)) || '';
        await insertNote({
          id: conflict_copy_id,
          kind: 'note',
          title: (title || words.untitled) + words.suffix,
          body: conflicts.includes('body') ? (ch.body as string) : String(existing.body),
          status: existing.status,
          position: await positionAfterNote(existing),
          meta: {},
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      }

      const version = Object.keys(update).length ? await writeNote(m.id, update, now) : Number(existing.version);
      return { status: conflicts.length ? 'conflict' : 'applied', version, conflict_copy_id };
    }

    async function upsertItem(m: Mutation, now: string): Promise<Omit<MutationResult, 'mid'>> {
      const existing = await getItemRow(m.id);
      const ch = cleanItemChanges(m.changes ?? {});
      if (!existing) {
        await assertIdFree('todo_items', m.id);
        const noteId = ch.note_id as string | undefined;
        if (!noteId || !await getNoteRow(noteId)) throw new AppError(404, 'NOT_FOUND', { note_id: 'not_found' });
        const done = (ch.done as boolean) ?? false;
        await insertItem({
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
        if (!ch.deleted_at) await restoreIfDeleted(noteId, now);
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
        await insertItem({
          id: conflict_copy_id,
          note_id: String(existing.note_id),
          text: ch.text as string,
          done: false,
          done_at: null,
          position: await positionAfterItem(existing),
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      }
      if (changed.length) await restoreIfDeleted(String(existing.note_id), now);
      const version = Object.keys(update).length ? await writeItem(existing, update, now) : Number(existing.version);
      return { status: conflicts.length ? 'conflict' : 'applied', version, conflict_copy_id };
    }

    async function tombstone(table: TableName, id: string, seq: number, now: string): Promise<void> {
      await db.prepare(`INSERT INTO tombstones (tbl, id, user_id, server_seq, purged_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tbl, id) DO UPDATE SET user_id = excluded.user_id, server_seq = excluded.server_seq, purged_at = excluded.purged_at`).run(table, id, uid, seq, now);
    }

    async function purgeNote(id: string, now: string, requireTrash = true): Promise<void> {
      const n = await getNoteRow(id);
      if (!n) return; // already gone: purging twice is fine
      if (requireTrash && !n.deleted_at) throw new AppError(409, 'NOT_IN_TRASH');
      const seq = await nextSeq(db, uid);
      for (const it of await db.prepare('SELECT id FROM todo_items WHERE note_id = ? AND user_id = ?').all(id, uid) as Row[]) await tombstone('items', String(it.id), seq, now);
      await db.prepare('DELETE FROM todo_items WHERE note_id = ? AND user_id = ?').run(id, uid);
      await db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(id, uid);
      await tombstone('notes', id, seq, now);
      events.emit('note.purged', { id });
    }

    async function purgeItem(id: string, now: string): Promise<void> {
      const it = await getItemRow(id);
      if (!it) return;
      await db.prepare('DELETE FROM todo_items WHERE id = ? AND user_id = ?').run(id, uid);
      await tombstone('items', id, await nextSeq(db, uid), now);
      events.emit('note.changed', { id: String(it.note_id) });
    }

    async function applyMutation(m: Mutation, now: string): Promise<MutationResult> {
      if (!m || typeof m !== 'object') throw new AppError(400, 'VALIDATION_FAILED', { mutation: 'invalid' });
      if (typeof m.id !== 'string' || !ID_RE.test(m.id)) throw new AppError(400, 'VALIDATION_FAILED', { id: 'invalid' });
      if (m.table !== 'notes' && m.table !== 'items') throw new AppError(400, 'VALIDATION_FAILED', { table: 'invalid' });
      if (m.changes !== undefined && !isPlainObject(m.changes)) throw new AppError(400, 'VALIDATION_FAILED', { changes: 'invalid' });
      if (m.base !== undefined && !isPlainObject(m.base)) throw new AppError(400, 'VALIDATION_FAILED', { base: 'invalid' });
      if (m.op === 'purge') {
        if (m.table === 'notes') await purgeNote(m.id, now);
        else await purgeItem(m.id, now);
        return { mid: m.mid, status: 'applied' };
      }
      if (m.op !== 'upsert') throw new AppError(400, 'VALIDATION_FAILED', { op: 'invalid' });
      const r = m.table === 'notes' ? await upsertNote(m, now) : await upsertItem(m, now);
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
      async push(mutations: Mutation[]): Promise<MutationResult[]> {
        if (!Array.isArray(mutations)) throw new AppError(400, 'VALIDATION_FAILED', { mutations: 'invalid' });
        if (mutations.length > LIMITS.pushBatchMax) throw new AppError(413, 'PAYLOAD_TOO_LARGE');
        return await write(async () => {
          const results: MutationResult[] = [];
          for (const m of mutations) {
            const mid = (m as Mutation | null)?.mid;
            if (typeof mid !== 'string' || !ID_RE.test(mid)) {
              results.push({ mid: String(mid ?? ''), status: 'rejected', error: 'VALIDATION_FAILED' });
              continue;
            }
            const prev = await db.prepare('SELECT result FROM applied_mutations WHERE user_id = ? AND mid = ?').get(uid, mid) as Row | undefined;
            if (prev) {
              results.push(JSON.parse(String(prev.result)));
              continue;
            }
            const now = nowIso();
            let res: MutationResult;
            try {
              res = await tx(db, () => applyMutation(m, now));
            } catch (err) {
              if (!(err instanceof AppError)) throw err;
              res = { mid, status: 'rejected', error: err.code };
            }
            await db.prepare('INSERT INTO applied_mutations (user_id, mid, result, applied_at) VALUES (?, ?, ?, ?)').run(uid, mid, JSON.stringify(res), now);
            results.push(res);
          }
          return results;
        });
      },

      /** Applies one change for the REST endpoints; validation errors become HTTP errors. */
      async apply(m: Omit<Mutation, 'mid'> & { mid?: string }): Promise<MutationResult> {
        const now = nowIso();
        return await write(() => applyMutation({ ...m, mid: m.mid ?? crypto.randomUUID() } as Mutation, now));
      },

      /** Everything changed after `cursor` (including tombstones), in pages. */
      async pull(cursor: number, limit = LIMITS.pullPageSize): Promise<PullResponse> {
        const c = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;
        const max = Number((await db.prepare('SELECT sync_seq FROM users WHERE id = ?').get(uid) as Row).sync_seq);
        const boundary = await db
          .prepare(
            `SELECT seq FROM (
               SELECT server_seq seq FROM notes WHERE user_id = ?1 AND server_seq > ?2
               UNION ALL SELECT server_seq FROM todo_items WHERE user_id = ?1 AND server_seq > ?2
               UNION ALL SELECT server_seq FROM tombstones WHERE user_id = ?1 AND server_seq > ?2
             ) changed ORDER BY seq LIMIT 1 OFFSET ?3`,
          )
          .get(uid, c, limit - 1) as Row | undefined;
        const upper = boundary ? Number(boundary.seq) : max;
        const notes = (await db.prepare('SELECT * FROM notes WHERE user_id = ? AND server_seq > ? AND server_seq <= ? ORDER BY server_seq').all(uid, c, upper) as Row[]).map(rowToNote);
        const items = (await db.prepare('SELECT * FROM todo_items WHERE user_id = ? AND server_seq > ? AND server_seq <= ? ORDER BY server_seq').all(uid, c, upper) as Row[]).map(rowToItem);
        const purged = (await db.prepare('SELECT tbl, id FROM tombstones WHERE user_id = ? AND server_seq > ? AND server_seq <= ?').all(uid, c, upper) as Row[]).map((r) => ({
          table: r.tbl as TableName,
          id: String(r.id),
        }));
        return { notes, items, purged, cursor: upper, has_more: upper < max };
      },

      async getNote(id: string): Promise<Note & { items: TodoItem[] }> {
        const n = await getNoteRow(id);
        if (!n) throw new AppError(404, 'NOT_FOUND');
        const items = (await db.prepare('SELECT * FROM todo_items WHERE note_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY done, position, id').all(id, uid) as Row[]).map(rowToItem);
        return { ...rowToNote(n), items };
      },

      /** Which of these notes still exist and are not in the trash. */
      async liveNotes(ids: string[]): Promise<string[]> {
        if (!ids.length) return [];
        const rows = await db.prepare(`SELECT id FROM notes WHERE user_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(', ')})`).all(uid, ...ids) as Row[];
        return rows.map((r) => String(r.id));
      },

      async getItem(id: string): Promise<TodoItem> {
        const r = await getItemRow(id);
        if (!r) throw new AppError(404, 'NOT_FOUND');
        return rowToItem(r);
      },

      async list(status: 'inbox' | 'active', offset: number, limit: number): Promise<{ notes: (Note & { progress: { done: number; total: number } })[]; next_cursor: string | null }> {
        const order = status === 'inbox' ? 'n.created_at DESC, n.id' : 'n.position, n.id';
        const rows = await db
          .prepare(
            `SELECT n.*, p.done_count, p.total_count FROM notes n
             CROSS JOIN LATERAL (
               SELECT COUNT(*) total_count, COALESCE(SUM(done), 0) done_count FROM todo_items i WHERE i.note_id = n.id AND i.deleted_at IS NULL
             ) p
             WHERE n.user_id = ? AND n.status = ? AND n.deleted_at IS NULL ORDER BY ${order} LIMIT ? OFFSET ?`,
          )
          .all(uid, status, limit + 1, offset) as Row[];
        const page = rows.slice(0, limit).map((r) => ({ ...rowToNote(r), progress: { done: Number(r.done_count), total: Number(r.total_count) } }));
        return { notes: page, next_cursor: rows.length > limit ? String(offset + limit) : null };
      },

      /** Quick capture into the inbox; resending the same id is harmless. */
      async capture(id: string, text: string): Promise<Note> {
        if (typeof text !== 'string' || !text.trim()) throw new AppError(400, 'VALIDATION_FAILED', { text: 'required' });
        if (!await getNoteRow(id)) await service.apply({ table: 'notes', op: 'upsert', id, changes: { kind: 'note', status: 'inbox', body: text } });
        return await service.getNote(id);
      },

      /** Moves a note between two neighbours (after_id above it, before_id below it). */
      async move(id: string, afterId: string | null, beforeId: string | null): Promise<Note> {
        const n = await getNoteRow(id);
        if (!n) throw new AppError(404, 'NOT_FOUND');
        const a = afterId ? await getNoteRow(afterId) : undefined;
        const b = beforeId ? await getNoteRow(beforeId) : undefined;
        if ((afterId && !a) || (beforeId && !b)) throw new AppError(400, 'VALIDATION_FAILED', { neighbour: 'not_found' });
        const position = keyBetween((a?.position as string) ?? null, (b?.position as string) ?? null);
        await service.apply({ table: 'notes', op: 'upsert', id, changes: { position } });
        return rowToNote((await getNoteRow(id))!);
      },

      async moveItem(id: string, afterId: string | null, beforeId: string | null): Promise<TodoItem> {
        const it = await getItemRow(id);
        if (!it) throw new AppError(404, 'NOT_FOUND');
        const a = afterId ? await getItemRow(afterId) : undefined;
        const b = beforeId ? await getItemRow(beforeId) : undefined;
        const position = keyBetween((a?.position as string) ?? null, (b?.position as string) ?? null);
        await service.apply({ table: 'items', op: 'upsert', id, changes: { position } });
        return rowToItem((await getItemRow(id))!);
      },

      /** Switches note <-> to-do without losing content (FR-2.6). */
      async setKind(id: string, kind: 'note' | 'todo'): Promise<void> {
        return await write(async () => {
          const n = await getNoteRow(id);
          if (!n) throw new AppError(404, 'NOT_FOUND');
          if (n.kind === kind) return;
          const now = nowIso();
          if (kind === 'todo') {
            const parsed = bodyToItems(String(n.body));
            const last = await db.prepare('SELECT MAX(position) p FROM todo_items WHERE note_id = ? AND deleted_at IS NULL').get(id) as Row;
            const keys = keysBetween((last?.p as string | null) ?? null, null, parsed.length);
            for (const [i, p] of parsed.entries()) {
              await insertItem({ id: crypto.randomUUID(), note_id: id, text: p.text, done: p.done, done_at: p.done ? now : null, position: keys[i]!, created_at: now, updated_at: now, deleted_at: null });
            }
            await writeNote(id, { kind: 'todo', body: '' }, now);
          } else {
            const items = await db.prepare('SELECT * FROM todo_items WHERE note_id = ? AND deleted_at IS NULL ORDER BY position, id').all(id) as Row[];
            const body = itemsToBody(items.map((r) => ({ text: String(r.text), done: Number(r.done) === 1 })));
            for (const it of items) await writeItem(it, { deleted_at: now }, now);
            await writeNote(id, { kind: 'note', body }, now);
          }
        });
      },

      async listTrash(): Promise<(Note & { purge_at: string })[]> {
        return (await db.prepare('SELECT * FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC').all(uid) as Row[]).map((r) => ({
          ...rowToNote(r),
          purge_at: new Date(Date.parse(String(r.deleted_at)) + opts.trashDays * DAY).toISOString(),
        }));
      },

      async emptyTrash(): Promise<number> {
        return await write(async () => {
          const ids = (await db.prepare('SELECT id FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL').all(uid) as Row[]).map((r) => String(r.id));
          const now = nowIso();
          for (const id of ids) await purgeNote(id, now);
          return ids.length;
        });
      },

      /** Deletes for good what went to the trash before `cutoff`. */
      async purgeExpired(cutoff: string, now: string): Promise<{ notes: number; items: number }> {
        return await write(async () => {
          const notes = await db.prepare('SELECT id FROM notes WHERE user_id = ? AND deleted_at < ?').all(uid, cutoff);
          for (const r of notes) await purgeNote(String(r.id), now);
          const items = await db.prepare('SELECT id FROM todo_items WHERE user_id = ? AND deleted_at < ?').all(uid, cutoff);
          for (const r of items) await purgeItem(String(r.id), now);
          return { notes: notes.length, items: items.length };
        });
      },
    };
    return service;
  }

  return {
    forUser,

    /** Scheduled, for every user: trash older than trashDays is deleted for good (FR-7.4). */
    async purgeExpired(now = new Date()): Promise<string> {
      const cutoff = new Date(now.getTime() - opts.trashDays * DAY).toISOString();
      const users = await db
        .prepare('SELECT user_id FROM notes WHERE deleted_at < ?1 UNION SELECT user_id FROM todo_items WHERE deleted_at < ?1')
        .all(cutoff);
      let notes = 0;
      let items = 0;
      for (const u of users) {
        const r = await forUser(String(u.user_id)).purgeExpired(cutoff, now.toISOString());
        notes += r.notes;
        items += r.items;
      }
      await db.prepare('DELETE FROM applied_mutations WHERE applied_at < ?').run(new Date(now.getTime() - 90 * DAY).toISOString());
      return `notes=${notes} items=${items}`;
    },
  };
}

export type NotesService = ReturnType<typeof createNotesService>;
export type UserNotes = ReturnType<NotesService['forUser']>;
