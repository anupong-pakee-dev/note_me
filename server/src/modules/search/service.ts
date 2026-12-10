import type { DB, Row } from '../../db/index.ts';
import type { EventBus } from '../../core/events.ts';
import { rowToNote } from '../notes/service.ts';
import type { Note } from '../../../../shared/model.ts';

// The index is fed by events, so the search engine can be swapped later
// without touching the notes module.
export function createSearchService(db: DB, events: EventBus) {
  function reindex(noteId: string): void {
    db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
    const n = db.prepare('SELECT id, user_id, title, body FROM notes WHERE id = ?').get(noteId) as Row | undefined;
    if (!n) return;
    const items = db.prepare('SELECT text FROM todo_items WHERE note_id = ? AND deleted_at IS NULL ORDER BY position').all(noteId) as Row[];
    db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body, items_text) VALUES (?, ?, ?, ?, ?)').run(
      noteId, n.user_id, n.title, n.body, items.map((i) => i.text).join('\n'),
    );
  }

  events.on('note.changed', ({ id }) => reindex(id));
  events.on('note.purged', ({ id }) => db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(id));

  return {
    reindex,

    rebuild(): number {
      db.exec('DELETE FROM notes_fts');
      const ids = db.prepare('SELECT id FROM notes').all() as Row[];
      for (const r of ids) reindex(String(r.id));
      return ids.length;
    },

    /** Rebuilds when the index is out of step with the notes (e.g. after a restore). */
    ensureIndex(): void {
      const a = Number((db.prepare('SELECT COUNT(*) n FROM notes').get() as Row).n);
      const b = Number((db.prepare('SELECT COUNT(*) n FROM notes_fts').get() as Row).n);
      if (a !== b) this.rebuild();
    },

    /**
     * Substring search over title, body and to-do items. Thai has no spaces
     * between words, so trigram matching is used instead of word tokens;
     * queries shorter than 3 characters fall back to LIKE.
     */
    search(userId: string, q: string, includeTrash: boolean, limit = 100): (Note & { match: string })[] {
      const query = q.trim();
      if (!query) return [];
      const trash = includeTrash ? '' : 'AND n.deleted_at IS NULL';
      let rows: Row[];
      if ([...query].length >= 3) {
        const phrase = '"' + query.replaceAll('"', '""') + '"';
        rows = db
          .prepare(
            `SELECT n.*, f.items_text FROM notes_fts f JOIN notes n ON n.id = f.note_id
             WHERE notes_fts MATCH ? AND f.user_id = ? AND n.user_id = ? ${trash} ORDER BY n.updated_at DESC LIMIT ?`,
          )
          .all(phrase, userId, userId, limit) as Row[];
      } else {
        const like = '%' + query.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
        rows = db
          .prepare(
            `SELECT n.*, f.items_text FROM notes n LEFT JOIN notes_fts f ON f.note_id = n.id
             WHERE n.user_id = ?3 AND (n.title LIKE ?1 ESCAPE '\\' OR n.body LIKE ?1 ESCAPE '\\' OR f.items_text LIKE ?1 ESCAPE '\\') ${trash}
             ORDER BY n.updated_at DESC LIMIT ?2`,
          )
          .all(like, limit, userId) as Row[];
      }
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
