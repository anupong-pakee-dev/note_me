// Japanese as a language of the app.

export const id = '002_locale_ja';

export const up = `
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_locale_check;
ALTER TABLE users ADD CONSTRAINT users_locale_check CHECK (locale IN ('th', 'en', 'ja'));
`;

export const down = `
UPDATE users SET locale = 'en' WHERE locale = 'ja';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_locale_check;
ALTER TABLE users ADD CONSTRAINT users_locale_check CHECK (locale IN ('th', 'en'));
`;
