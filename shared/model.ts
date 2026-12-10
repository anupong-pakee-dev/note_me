// Types and rules shared by the server and the PWA client.

export type NoteKind = 'note' | 'todo';
export type NoteStatus = 'inbox' | 'active';
export type TableName = 'notes' | 'items';

export interface Note {
  id: string;
  kind: NoteKind;
  title: string;
  body: string;
  status: NoteStatus;
  position: string;
  meta: Record<string, unknown>;
  version: number;
  server_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface TodoItem {
  id: string;
  note_id: string;
  text: string;
  done: boolean;
  done_at: string | null;
  position: string;
  version: number;
  server_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * One queued change. `changes` holds only the fields that changed.
 * `base` holds the value each text field had before this device edited it,
 * so the server can tell a real conflict from an unrelated concurrent change.
 */
export interface Mutation {
  mid: string;
  table: TableName;
  op: 'upsert' | 'purge';
  id: string;
  base_version?: number | null;
  base?: Record<string, unknown>;
  changes?: Record<string, unknown>;
}

export type MutationStatus = 'applied' | 'conflict' | 'rejected';

export interface MutationResult {
  mid: string;
  status: MutationStatus;
  /** Server version of the record after this mutation (when it still exists). */
  version?: number;
  conflict_copy_id?: string;
  error?: string;
}

export interface PullResponse {
  notes: Note[];
  items: TodoItem[];
  purged: { table: TableName; id: string }[];
  cursor: number;
  has_more: boolean;
}

/** Text fields: a concurrent edit creates a conflict copy instead of overwriting. */
export const TEXT_FIELDS: Record<TableName, readonly string[]> = {
  notes: ['title', 'body'],
  items: ['text'],
};

/** State fields: last write wins. */
export const STATE_FIELDS: Record<TableName, readonly string[]> = {
  notes: ['kind', 'status', 'position', 'meta', 'deleted_at'],
  items: ['done', 'done_at', 'position', 'deleted_at'],
};

export const LIMITS = {
  titleMax: 1_000,
  bodyMaxBytes: 1_000_000,
  itemTextMax: 10_000,
  itemsPerNote: 2_000,
  metaMaxBytes: 50_000,
  pushBatchMax: 500,
  pullPageSize: 1_000,
};

export const TRASH_DAYS = 30;

export const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Shows a card's sort order: position, then id as a stable tie-breaker. */
export function comparePosition(a: { position: string; id: string }, b: { position: string; id: string }): number {
  if (a.position < b.position) return -1;
  if (a.position > b.position) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Display order of to-do items: unfinished first, finished last (FR-2.5). */
export function compareItems(a: TodoItem, b: TodoItem): number {
  if (a.done !== b.done) return a.done ? 1 : -1;
  return comparePosition(a, b);
}
