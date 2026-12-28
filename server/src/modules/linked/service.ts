import { AppError } from '../../core/errors.ts';
import type { SsoClient } from '../../config.ts';
import type { NotesService } from '../notes/service.ts';
import { ID_RE } from '../../../../shared/model.ts';

// Income/expense entries and savings deposits in the linked budget app that are
// attached to notes (or to-do items), and savings goals whose monthly to-do list a note is.
// The budget app keeps the entries (and the note id on each); this module only
// asks it, server to server, with the client secret both apps already share.
// Nothing is copied here, so a note always shows the entry as it is now.

export interface LinkedEntry {
  id: string;
  type: 'income' | 'expense';
  name: string;
  amount: number; // satang
  occurredOn: string; // YYYY-MM-DD
  noteId: string;
  noteItemIds: string[];
  deleted: boolean;
}

export interface LinkedDeposit {
  id: string;
  goalId: string;
  goalName: string;
  amount: number;
  occurredOn: string;
  noteId: string;
  noteItemIds: string[];
  deleted: boolean;
}

export interface LinkedGoal {
  id: string;
  name: string;
  targetAmount: number;
  saved: number;
  targetMonth: string | null;
  noteId: string | null;
}

export interface NoteLinks {
  entries: LinkedEntry[];
  deposits: LinkedDeposit[];
  goals: LinkedGoal[];
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function createLinkedService(client: SsoClient, notes: NotesService, fetchImpl: typeof fetch) {
  async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${client.clientApiUrl}/api/v1/partner${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${client.clientSecret}`, 'X-Client-Id': client.clientId },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new AppError(502, 'LINKED_APP_UNAVAILABLE');
    }
    const data = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; fields?: Record<string, { code?: string }> } };
    if (res.ok) return data;
    const code = data.error?.code;
    if (code === 'PARTNER_USER_UNKNOWN') throw new AppError(409, 'LINKED_ACCOUNT_MISSING');
    if (res.status === 400 && code === 'VALIDATION_FAILED') {
      const fields: Record<string, string> = {};
      for (const [k, f] of Object.entries(data.error?.fields ?? {})) fields[k] = String(f?.code ?? 'invalid');
      throw new AppError(400, 'VALIDATION_FAILED', fields);
    }
    throw new AppError(502, 'LINKED_APP_UNAVAILABLE');
  }

  /** The note must be the person's own (a note of someone else behaves as missing). */
  async function ownNote(userId: string, noteId: unknown): Promise<string> {
    const id = str(noteId);
    if (!ID_RE.test(id)) throw new AppError(404, 'NOT_FOUND');
    await notes.forUser(userId).getNote(id); // throws NOT_FOUND
    return id;
  }

  /**
   * The note, and optionally some of its own to-do items (one ticked item, or the items
   * of a ticked total), as fields for the budget app.
   */
  async function source(userId: string, input: Record<string, unknown>): Promise<{ note_id: string; note_item_ids?: string[] }> {
    const noteId = await ownNote(userId, input.note_id);
    if (input.item_ids === undefined || input.item_ids === null) return { note_id: noteId };
    if (!Array.isArray(input.item_ids) || input.item_ids.length > 120) throw new AppError(400, 'VALIDATION_FAILED', { item_ids: 'invalid' });
    const own = new Set((await notes.forUser(userId).getNote(noteId)).items.map((it) => it.id));
    const ids = [...new Set(input.item_ids.map(str))];
    if (ids.some((id) => !own.has(id))) throw new AppError(404, 'NOT_FOUND', { item_ids: 'not_found' });
    return { note_id: noteId, note_item_ids: ids };
  }

  return {
    async linksFor(userId: string, noteId: unknown): Promise<NoteLinks> {
      const id = await ownNote(userId, noteId);
      const r = await call<Partial<NoteLinks>>('/entries/by-notes', { subject: userId, note_ids: [id] });
      return { entries: r.entries ?? [], deposits: r.deposits ?? [], goals: r.goals ?? [] };
    },

    async goals(userId: string): Promise<{ goals: LinkedGoal[] }> {
      return call('/savings/goals', { subject: userId });
    },

    async addDeposit(userId: string, input: Record<string, unknown>): Promise<{ deposit: LinkedDeposit }> {
      return call('/savings/deposits', {
        subject: userId,
        ...await source(userId, input),
        goal_id: input.goal_id,
        amount: input.amount,
        ...(input.occurred_on !== undefined ? { occurred_on: input.occurred_on } : {}),
      });
    },

    async addEntry(userId: string, input: Record<string, unknown>): Promise<{ entry: LinkedEntry }> {
      return call('/entries', {
        subject: userId,
        ...await source(userId, input),
        type: input.type,
        name: input.name,
        amount: input.amount,
        ...(input.occurred_on !== undefined ? { occurred_on: input.occurred_on } : {}),
      });
    },
  };
}

export type LinkedService = ReturnType<typeof createLinkedService>;
