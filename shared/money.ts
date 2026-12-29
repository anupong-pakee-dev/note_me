// Baht amounts for entries sent to the linked budget app. Amounts travel in satang
// (1 baht = 100 satang), like the budget app stores them.

export const AMOUNT_MAX = 99_999_999_999; // ฿999,999,999.99

/** "1,250.5" → 125050; null when it is not a positive amount with at most 2 decimals. */
export function parseAmount(input: string): number | null {
  const s = input.normalize('NFKC').trim().replace(/[,\s฿]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const satang = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return satang >= 1 && satang <= AMOUNT_MAX ? satang : null;
}

const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`;
const BAHT_FIRST = new RegExp(String.raw`฿\s*(${NUMBER})`);
const BAHT_AFTER = new RegExp(String.raw`(?<![\d.,])(${NUMBER})\s*(?:บาท|baht|thb|バーツ)`, 'i');
const ANY = new RegExp(String.raw`(?<![\d/:.-])(${NUMBER})(?![\d/:.-]*\d)`, 'g');

/**
 * A best guess at the amount a note is about, to fill the form in: a number next to
 * ฿/บาท/baht/バーツ wins, otherwise the first plain number (dates and times are skipped).
 */
export function guessAmount(input: string): number | null {
  const text = input.normalize('NFKC'); // full-width digits, as Japanese keyboards type them
  const m = BAHT_FIRST.exec(text) ?? BAHT_AFTER.exec(text);
  if (m) return parseAmount(m[1]!);
  for (const n of text.matchAll(ANY)) {
    const v = parseAmount(n[1]!);
    if (v !== null) return v;
  }
  return null;
}

/** 125050 → "1,250.50" (for an input box). */
export function amountToInput(satang: number): string {
  return (satang / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
