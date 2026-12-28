// Sync engine: push the outbox in order, then pull what changed since the
// last cursor. Runs on start, when back online, shortly after each edit,
// and when the app regains focus (iOS has no background sync).

import { useSyncExternalStore } from 'react';
import { db, getMeta, onLocalChange, setMeta, syncState } from './db.ts';
import { api, ApiError, NetworkError } from './api.ts';
import { applyRemote } from './repo.ts';
import type { MutationResult, PullResponse } from '../../../shared/model.ts';

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'error' | 'signed-out';

interface SyncStatus {
  phase: SyncPhase;
  lastSyncedAt: string | null;
  error: string | null;
  rejected: number;
}

let status: SyncStatus = { phase: 'idle', lastSyncedAt: null, error: null, rejected: 0 };
const subs = new Set<() => void>();

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const fn of subs) fn();
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => status,
  );
}

const PUSH_BATCH = 200;
let running: Promise<void> | null = null;
let next: Promise<void> | null = null;
let enabled = false;

/** Thrown when the account changed (or signed out) while a sync was running. */
class SyncAborted extends Error {}

/** A sync belongs to the account whose database it started with; it stops if that changes. */
function guard(local: typeof db): void {
  if (!enabled || db !== local) throw new SyncAborted();
}

async function push(local: typeof db): Promise<void> {
  for (;;) {
    guard(local);
    const batch = await db.outbox.orderBy('seq').limit(PUSH_BATCH).toArray();
    if (!batch.length) return;
    syncState.inflightMax = batch.at(-1)!.seq!;
    const mutations = batch.map(({ mid, table, op, id, base_version, base, changes }) => ({ mid, table, op, id, base_version, base, changes }));
    let results: MutationResult[];
    guard(local);
    try {
      ({ results } = await api<{ results: MutationResult[] }>('POST', '/sync/push', { mutations }));
    } finally {
      syncState.inflightMax = 0;
    }
    guard(local);
    const byMid = new Map(results.map((r) => [r.mid, r]));
    await db.transaction('rw', [db.outbox, db.notes, db.items], async () => {
      for (const e of batch) {
        const r = byMid.get(e.mid);
        if (!r) continue;
        if (r.status === 'rejected') {
          console.warn('sync: change rejected by server', r.error, e);
          setStatus({ rejected: status.rejected + 1 });
        }
        await db.outbox.delete(e.seq!);
        // Later queued edits of the same record now build on the new version.
        if (r.status === 'applied' && r.version != null) {
          const table = e.table === 'notes' ? db.notes : db.items;
          await table.update(e.id, { version: r.version });
          const later = await db.outbox.where('key').equals(e.key).toArray();
          for (const l of later) if (l.seq! > e.seq!) await db.outbox.update(l.seq!, { base_version: r.version });
        }
      }
    });
  }
}

async function pull(local: typeof db): Promise<void> {
  let cursor = await getMeta<number>('cursor', 0);
  for (;;) {
    guard(local);
    const page = await api<PullResponse>('GET', `/sync/pull?cursor=${cursor}`);
    guard(local);
    await applyRemote(page);
    cursor = page.cursor;
    await setMeta('cursor', cursor);
    if (!page.has_more) return;
  }
}

/** Resolves when a sync that started after this call is over (also when it failed; see `syncedSince`). */
export function syncNow(): Promise<void> {
  if (!enabled) return Promise.resolve();
  if (running) {
    return (next ??= running.then(() => {
      next = null;
      return syncNow();
    }));
  }
  running = runSync().finally(() => {
    running = null;
  });
  return running;
}

/** Whether a sync has succeeded since that moment (ms). */
export function syncedSince(ms: number): boolean {
  return status.lastSyncedAt !== null && Date.parse(status.lastSyncedAt) >= ms;
}

async function runSync(): Promise<void> {
  setStatus({ phase: 'syncing', error: null });
  try {
    const local = db;
    await push(local);
    await pull(local);
    setStatus({ phase: 'idle', lastSyncedAt: new Date().toISOString() });
  } catch (err) {
    if (err instanceof SyncAborted) setStatus({ phase: 'idle' });
    else if (err instanceof NetworkError) setStatus({ phase: 'offline' });
    else if (err instanceof ApiError && err.status === 401) setStatus({ phase: 'signed-out' });
    else setStatus({ phase: 'error', error: err instanceof Error ? err.message : String(err) });
  }
}

let debounce: number | undefined;
function scheduleSync(delay = 1500): void {
  window.clearTimeout(debounce);
  debounce = window.setTimeout(() => void syncNow(), delay);
}

let started = false;
export function startSync(): void {
  enabled = true;
  if (started) {
    void syncNow();
    return;
  }
  started = true;
  onLocalChange(() => {
    if (!running) scheduleSync();
  });
  window.addEventListener('online', () => void syncNow());
  window.addEventListener('offline', () => setStatus({ phase: 'offline' }));
  window.addEventListener('focus', () => scheduleSync(200));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync(200);
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow();
  }, 60_000);
  if (!navigator.onLine) setStatus({ phase: 'offline' });
  void syncNow();
}

export function stopSync(): void {
  enabled = false;
  window.clearTimeout(debounce);
  setStatus({ phase: 'idle', lastSyncedAt: null, error: null, rejected: 0 });
}

/** Forget the cursor so the next sync downloads everything again. */
export async function resetSyncCursor(): Promise<void> {
  await setMeta('cursor', 0);
}
