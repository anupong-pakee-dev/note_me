// Offline search over local data: plain substring matching, so Thai text
// without spaces is found from any part of a word (FR-6.3, FR-6.4).

import { db, getLocalVersion } from './db.ts';
import type { Note } from '../../../shared/model.ts';

interface Entry {
  note: Note;
  haystack: string; // lower-cased title + body + item texts
  itemsText: string;
}

let cache: { version: number; entries: Entry[] } | null = null;

async function entries(): Promise<Entry[]> {
  const v = getLocalVersion();
  if (cache && cache.version === v) return cache.entries;
  const [notes, items] = await Promise.all([db.notes.toArray(), db.items.toArray()]);
  const byNote = new Map<string, string[]>();
  for (const it of items) {
    if (it.deleted_at) continue;
    let list = byNote.get(it.note_id);
    if (!list) byNote.set(it.note_id, (list = []));
    list.push(it.text);
  }
  const list = notes.map((note) => {
    const itemsText = (byNote.get(note.id) ?? []).join('\n');
    return { note, itemsText, haystack: `${note.title}\n${note.body}\n${itemsText}`.toLocaleLowerCase() };
  });
  cache = { version: v, entries: list };
  return list;
}

export interface SearchHit {
  note: Note;
  snippet: string;
}

export async function searchLocal(query: string, includeTrash: boolean, limit = 200): Promise<SearchHit[]> {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  const out: SearchHit[] = [];
  for (const e of await entries()) {
    if (!includeTrash && e.note.deleted_at) continue;
    if (!e.haystack.includes(q)) continue;
    out.push({ note: e.note, snippet: snippetFor([e.note.body, e.itemsText, e.note.title], q) });
  }
  out.sort((a, b) => (a.note.updated_at < b.note.updated_at ? 1 : -1));
  return out.slice(0, limit);
}

function snippetFor(fields: string[], q: string): string {
  for (const f of fields) {
    const at = f.toLocaleLowerCase().indexOf(q);
    if (at < 0) continue;
    const start = Math.max(0, at - 40);
    return (start > 0 ? '…' : '') + f.slice(start, at + q.length + 100).replace(/\s+/g, ' ');
  }
  return fields[0]!.slice(0, 140);
}

/** Splits text into plain and matching parts for highlighting (rendered as text, never HTML). */
export function splitMatches(text: string, query: string): { text: string; hit: boolean }[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [{ text, hit: false }];
  const lower = text.toLocaleLowerCase();
  const parts: { text: string; hit: boolean }[] = [];
  let i = 0;
  for (;;) {
    const at = lower.indexOf(q, i);
    if (at < 0) break;
    if (at > i) parts.push({ text: text.slice(i, at), hit: false });
    parts.push({ text: text.slice(at, at + q.length), hit: true });
    i = at + q.length;
  }
  if (i < text.length) parts.push({ text: text.slice(i), hit: false });
  return parts;
}
