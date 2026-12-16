import { useSyncExternalStore } from 'react';

// Status notices that pop up over any screen (saved, deleted with undo, offline …).

export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface Toast {
  id: number;
  kind: ToastKind;
  title?: string;
  message: string;
  action?: { label: string; run: () => void };
  /** Milliseconds on screen; null stays until closed (or replaced by key). */
  duration: number | null;
  /** A toast with the same key replaces the older one (e.g. offline → online). */
  key?: string;
}

export interface ToastOptions {
  kind?: ToastKind;
  title?: string;
  action?: Toast['action'];
  duration?: number | null;
  key?: string;
}

const DEFAULT_MS: Record<ToastKind, number> = { success: 4500, info: 6000, warning: 7000, error: 8000 };
const MAX = 4;

let toasts: Toast[] = [];
let nextId = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((fn) => fn());

export function showToast(message: string, opts: ToastOptions = {}): number {
  const kind = opts.kind ?? 'info';
  const t: Toast = { ...opts, message, kind, id: nextId++, duration: opts.duration === undefined ? DEFAULT_MS[kind] : opts.duration };
  const rest = t.key ? toasts.filter((x) => x.key !== t.key) : toasts;
  toasts = [...rest, t].slice(-MAX);
  emit();
  return t.id;
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => toasts,
  );
}
