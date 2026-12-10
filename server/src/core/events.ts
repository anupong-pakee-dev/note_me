// In-process event bus: modules react to each other's changes without
// importing each other (e.g. the search index listens to notes).

export interface EventMap {
  'note.changed': { id: string };
  'note.purged': { id: string };
  'item.completed': { id: string; note_id: string };
  'data.imported': { notes: number };
}

type Handler<K extends keyof EventMap> = (payload: EventMap[K]) => void;

export class EventBus {
  private handlers = new Map<keyof EventMap, Set<Handler<any>>>();

  on<K extends keyof EventMap>(name: K, handler: Handler<K>): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(handler);
    return () => set!.delete(handler);
  }

  /** Handlers run synchronously, inside the caller's transaction. */
  emit<K extends keyof EventMap>(name: K, payload: EventMap[K]): void {
    for (const h of this.handlers.get(name) ?? []) h(payload);
  }
}
