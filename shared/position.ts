import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/**
 * Fractional index between two neighbours (either may be null for an end).
 * Two devices can produce the same key or out-of-order neighbours; that must
 * never throw, so fall back to a key after `a`.
 */
export function keyBetween(a: string | null | undefined, b: string | null | undefined): string {
  const lo = a ?? null;
  const hi = b ?? null;
  try {
    if (lo !== null && hi !== null && lo >= hi) return generateKeyBetween(lo, null);
    return generateKeyBetween(lo, hi);
  } catch {
    try {
      return generateKeyBetween(lo, null);
    } catch {
      return generateKeyBetween(null, null);
    }
  }
}

export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  try {
    return generateNKeysBetween(a, b, n);
  } catch {
    return generateNKeysBetween(a, null, n);
  }
}

/** True when `key` is a well-formed fractional index. */
export function isValidPosition(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > 200) return false;
  try {
    generateKeyBetween(key, null);
    return true;
  } catch {
    return false;
  }
}
