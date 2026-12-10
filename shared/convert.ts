// Note <-> to-do conversion (FR-2.6): no text is ever lost.

const CHECK_RE = /^\s*[-*]\s+\[( |x|X)\]\s?(.*)$/;

export interface ParsedItem {
  text: string;
  done: boolean;
}

/** Note body -> to-do items: every non-empty line becomes an item. */
export function bodyToItems(body: string): ParsedItem[] {
  const out: ParsedItem[] = [];
  for (const raw of body.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const m = CHECK_RE.exec(raw);
    if (m) out.push({ text: m[2] ?? '', done: m[1] !== ' ' });
    else out.push({ text: raw, done: false });
  }
  return out;
}

/** To-do items (in order) -> note body of `- [ ]` / `- [x]` lines. */
export function itemsToBody(items: readonly { text: string; done: boolean }[]): string {
  return items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n');
}

/** Short preview of a body for cards and search results. */
export function previewText(body: string, max = 280): string {
  const t = body.trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}
