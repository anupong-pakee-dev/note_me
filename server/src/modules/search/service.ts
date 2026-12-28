import type { DB } from '../../db/index.ts';
import { rowToNote } from '../notes/service.ts';
import type { Note } from '../../../../shared/model.ts';

export function createSearchService(db: DB) {
  return {
    /**
     * Substring search over title, body and to-do items. Thai has no spaces between
     * words, so whole-text matching is used instead of word tokens. It reads only the
     * person's own notes (found by index), so it needs no search index of its own.
     */
    async search(userId: string, q: string, includeTrash: boolean, limit = 100): Promise<(Note & { match: string })[]> {
      const query = q.replaceAll('\0', '').trim();
      if (!query) return [];
      const like = '%' + query.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      const rows = await db
        .prepare(
          `SELECT n.*, i.items_text FROM notes n
           CROSS JOIN LATERAL (
             SELECT string_agg(text, chr(10) ORDER BY position, id) items_text FROM todo_items WHERE note_id = n.id AND deleted_at IS NULL
           ) i
           WHERE n.user_id = ?1 AND (n.title ILIKE ?2 OR n.body ILIKE ?2 OR i.items_text ILIKE ?2) ${includeTrash ? '' : 'AND n.deleted_at IS NULL'}
           ORDER BY n.updated_at DESC LIMIT ?3`,
        )
        .all(userId, like, limit);
      const lower = query.toLocaleLowerCase();
      return rows.map((r) => {
        const fields = [String(r.title), String(r.body), String(r.items_text ?? '')];
        const hit = fields.find((f) => f.toLocaleLowerCase().includes(lower)) ?? '';
        const at = hit.toLocaleLowerCase().indexOf(lower);
        const match = at < 0 ? '' : (at > 40 ? '…' : '') + hit.slice(Math.max(0, at - 40), at + query.length + 80);
        return { ...rowToNote(r), match };
      });
    },
  };
}

export type SearchService = ReturnType<typeof createSearchService>;
