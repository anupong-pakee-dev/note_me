import { strToU8, zipSync } from 'fflate';
import crypto from 'node:crypto';
import { type DB, type Row, lockUser, nextSeq, nowIso, tx } from '../../db/index.ts';
import { AppError } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import { rowToItem, rowToNote } from '../notes/service.ts';
import { ID_RE, LIMITS, compareItems, comparePosition, type Note, type TodoItem } from '../../../../shared/model.ts';
import { isValidPosition, keyBetween } from '../../../../shared/position.ts';
import { itemsToBody } from '../../../../shared/convert.ts';

export const EXPORT_FORMAT = 'note_me.export';
export const EXPORT_VERSION = 1;

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: number;
  exported_at: string;
  notes: (Note & { items: TodoItem[] })[];
}

// Export and import always work on one user's data (FR-8.1, FR-8.3).
export function createDataService(db: DB, events: EventBus, opts: { quota: { notes: number; bytes: number } }) {
  async function allNotes(uid: string): Promise<(Note & { items: TodoItem[] })[]> {
    const items = (await db.prepare('SELECT * FROM todo_items WHERE user_id = ? ORDER BY note_id, position, id').all(uid) as Row[]).map(rowToItem);
    const byNote = new Map<string, TodoItem[]>();
    for (const it of items) {
      let list = byNote.get(it.note_id);
      if (!list) byNote.set(it.note_id, (list = []));
      list.push(it);
    }
    return (await db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY status, position, id').all(uid) as Row[]).map((r) => ({
      ...rowToNote(r),
      items: byNote.get(String(r.id)) ?? [],
    }));
  }

  return {
    /** Every field of every note (trash included), re-importable (FR-8.1). */
    async exportJson(uid: string): Promise<ExportFile> {
      return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exported_at: nowIso(), notes: await allNotes(uid) };
    },

    /** One .md file per note in a zip; to-dos become - [ ] / - [x] (FR-8.2). */
    async exportMarkdownZip(uid: string): Promise<Uint8Array> {
      const files: Record<string, Uint8Array> = {};
      const used = new Set<string>();
      const notes = (await allNotes(uid)).filter((n) => !n.deleted_at);
      notes.sort((a, b) => (a.status === b.status ? comparePosition(a, b) : a.status === 'inbox' ? -1 : 1));
      for (const n of notes) {
        const firstLine = (n.title || n.body.split('\n')[0] || 'note').trim();
        let base = firstLine.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').slice(0, 60).trim() || 'note';
        let name = `${n.status === 'inbox' ? 'inbox/' : ''}${base}.md`;
        if (used.has(name)) name = `${n.status === 'inbox' ? 'inbox/' : ''}${base}-${n.id.slice(0, 8)}.md`;
        used.add(name);
        const live = n.items.filter((i) => !i.deleted_at).sort(compareItems);
        const content = n.kind === 'todo' ? itemsToBody(live) : n.body;
        const front = ['---', `id: ${n.id}`, `kind: ${n.kind}`, `status: ${n.status}`, `created: ${n.created_at}`, `updated: ${n.updated_at}`, '---', ''];
        const md = front.join('\n') + (n.title ? `# ${n.title}\n\n` : '') + content + '\n';
        files[name] = strToU8(md);
      }
      return zipSync(files, { level: 6 });
    },

    /**
     * Adds notes from an export; the user's own existing ids are skipped and
     * nothing is overwritten. An id that another user has gets a new id,
     * without saying so (FR-8.3). Imported data always belongs to `uid`.
     */
    async importJson(uid: string, file: unknown): Promise<{ notes_added: number; notes_skipped: number; items_added: number; items_skipped: number }> {
      const f = file as Partial<ExportFile>;
      if (!f || f.format !== EXPORT_FORMAT || typeof f.version !== 'number' || f.version > EXPORT_VERSION || !Array.isArray(f.notes))
        throw new AppError(400, 'IMPORT_INVALID');
      const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
      const iso = (v: unknown, fallback: string | null) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : fallback);
      const result = { notes_added: 0, notes_skipped: 0, items_added: 0, items_skipped: 0 };
      const owner = async (table: 'notes' | 'todo_items', id: string) =>
        (await db.prepare(`SELECT user_id FROM ${table} WHERE id = ?`).get(id) as Row | undefined)?.user_id as string | undefined;
      await tx(db, async () => {
        await lockUser(db, uid);
        const now = nowIso();
        let lastPos: string | null = (await db.prepare('SELECT MAX(position) p FROM notes WHERE user_id = ?').get(uid) as Row).p as string | null;
        const usage = await db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM notes WHERE user_id = ?1) n,
                    COALESCE((SELECT SUM(octet_length(title) + octet_length(body)) FROM notes WHERE user_id = ?1), 0)
                  + COALESCE((SELECT SUM(octet_length(text)) FROM todo_items WHERE user_id = ?1), 0) b`,
          )
          .get(uid) as Row;
        let noteCount = Number(usage.n);
        let bytes = Number(usage.b);
        for (const n of f.notes!) {
          if (!n || typeof n.id !== 'string' || !ID_RE.test(n.id)) throw new AppError(400, 'IMPORT_INVALID');
          const noteOwner = await owner('notes', n.id);
          if (noteOwner === uid) {
            result.notes_skipped++;
            result.items_skipped += Array.isArray(n.items) ? n.items.length : 0;
            continue;
          }
          const noteId = noteOwner ? crypto.randomUUID() : n.id;
          noteCount++;
          bytes += Buffer.byteLength(str(n.title, LIMITS.titleMax)) + Buffer.byteLength(str(n.body, LIMITS.bodyMaxBytes));
          for (const it of Array.isArray(n.items) ? n.items : []) bytes += Buffer.byteLength(str(it?.text, LIMITS.itemTextMax));
          if (noteCount > opts.quota.notes || bytes > opts.quota.bytes) throw new AppError(403, 'QUOTA_EXCEEDED');
          const position = isValidPosition(n.position) ? n.position : (lastPos = keyBetween(lastPos, null));
          const body = str(n.body, LIMITS.bodyMaxBytes);
          await db.prepare(
            `INSERT INTO notes (id, user_id, kind, title, body, status, position, meta, version, server_seq, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          ).run(
            noteId,
            uid,
            n.kind === 'todo' ? 'todo' : 'note',
            str(n.title, LIMITS.titleMax),
            body,
            n.status === 'inbox' ? 'inbox' : 'active',
            position,
            JSON.stringify(n.meta && typeof n.meta === 'object' && !Array.isArray(n.meta) ? n.meta : {}),
            await nextSeq(db, uid),
            iso(n.created_at, now),
            iso(n.updated_at, now),
            iso(n.deleted_at, null),
          );
          result.notes_added++;
          let itemPos: string | null = null;
          for (const it of Array.isArray(n.items) ? n.items : []) {
            if (!it || typeof it.id !== 'string' || !ID_RE.test(it.id)) {
              result.items_skipped++;
              continue;
            }
            const itemOwner = await owner('todo_items', it.id);
            if (itemOwner === uid) {
              result.items_skipped++;
              continue;
            }
            const itemId = itemOwner ? crypto.randomUUID() : it.id;
            const pos = isValidPosition(it.position) ? it.position : (itemPos = keyBetween(itemPos, null));
            await db.prepare(
              `INSERT INTO todo_items (id, user_id, note_id, text, done, done_at, position, version, server_seq, created_at, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
            ).run(
              itemId, uid, noteId, str(it.text, LIMITS.itemTextMax), it.done ? 1 : 0, iso(it.done_at, null), pos,
              await nextSeq(db, uid), iso(it.created_at, now), iso(it.updated_at, now), iso(it.deleted_at, null),
            );
            result.items_added++;
          }
          events.emit('note.changed', { id: noteId });
        }
      });
      events.emit('data.imported', { notes: result.notes_added });
      return result;
    },
  };
}

export type DataService = ReturnType<typeof createDataService>;
