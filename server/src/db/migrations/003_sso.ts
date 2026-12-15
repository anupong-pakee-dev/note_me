// Single sign-on: note_me signs people in for another app (e.g. beginning_me).
// The other app gets a session of its own here (sessions.client_id), so it shows
// in the account's device list, slides like any session and is revoked with the
// others (password change, suspension, account deletion).

export const id = '003_sso';

export const up = `
  ALTER TABLE sessions ADD COLUMN client_id TEXT;
  CREATE TABLE sso_codes (
    code_hash       TEXT PRIMARY KEY,
    client_id       TEXT NOT NULL,
    user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    redirect_uri    TEXT NOT NULL,
    code_challenge  TEXT NOT NULL,
    device_label    TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    used_at         TEXT
  );
`;

export const down = `
  DROP TABLE sso_codes;
  DELETE FROM sessions WHERE client_id IS NOT NULL;
  ALTER TABLE sessions DROP COLUMN client_id;
`;
