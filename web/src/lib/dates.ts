// Stored as UTC; shown in Asia/Bangkok, Buddhist era for Thai (section 8).

const TZ = 'Asia/Bangkok';

const INTL: Record<string, string> = { th: 'th-TH-u-ca-buddhist', ja: 'ja-JP' };

function intlLocale(locale: string): string {
  return INTL[locale] ?? 'en-GB';
}

export function formatDateTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ }).format(new Date(iso));
}

export function formatDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium', timeZone: TZ }).format(new Date(iso));
}

export function daysLeft(deletedAt: string, days: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(deletedAt) + days * 86_400_000 - now) / 86_400_000));
}
