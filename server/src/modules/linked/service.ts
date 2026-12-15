import { AppError } from '../../core/errors.ts';
import type { SsoClient } from '../../config.ts';
import type { NotesService } from '../notes/service.ts';
import { ID_RE } from '../../../../shared/model.ts';

// Income/expense entries in the linked budget app that are attached to notes.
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
  deleted: boolean;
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
  function ownNote(userId: string, noteId: unknown): string {
    const id = str(noteId);
    if (!ID_RE.test(id)) throw new AppError(404, 'NOT_FOUND');
    notes.forUser(userId).getNote(id); // throws NOT_FOUND
    return id;
  }

  return {
    async entriesFor(userId: string, noteId: unknown): Promise<{ entries: LinkedEntry[] }> {
      const id = ownNote(userId, noteId);
      return call('/entries/by-notes', { subject: userId, note_ids: [id] });
    },

    async addEntry(userId: string, input: Record<string, unknown>): Promise<{ entry: LinkedEntry }> {
      const id = ownNote(userId, input.note_id);
      return call('/entries', {
        subject: userId,
        note_id: id,
        type: input.type,
        name: input.name,
        amount: input.amount,
        ...(input.occurred_on !== undefined ? { occurred_on: input.occurred_on } : {}),
      });
    },
  };
}

export type LinkedService = ReturnType<typeof createLinkedService>;
