// The languages of the app. Adding one: its texts in errors.ts, mailer.ts and
// web/src/locales, one line here, and a migration for the CHECK on users.locale.

export const LOCALES = ['th', 'en', 'ja'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'th';

export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);

export const toLocale = (v: unknown): Locale => (isLocale(v) ? v : DEFAULT_LOCALE);

/** The browser's first language, for people who are not signed in. */
export const localeFromHeader = (header: unknown): Locale => toLocale(String(header ?? '').trim().slice(0, 2).toLowerCase());
