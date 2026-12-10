import crypto from 'node:crypto';
import type { DB, Row } from '../index.ts';

// Single user -> many users (design doc 1.0, sections 2.5 and 4).
// Existing data is kept and given to the first account (assumption 14.11).
// That account gets a placeholder e-mail; set the real one with:
//   npm run cli -- set-email owner@note-me.invalid you@example.com

export const id = '002_multi_user';
export const PLACEHOLDER_EMAIL = 'owner@note-me.invalid';

export function up(db: DB): void {
  const old = db.prepare('SELECT * FROM users WHERE id = 1').get() as Row | undefined;
  const ownerId = crypto.randomUUID();

  db.exec(`
    ALTER TABLE users RENAME TO users_v1;
    CREATE TABLE users (
      id                TEXT PRIMARY KEY,
      email             TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email_verified_at TEXT,
      password_hash     TEXT NOT NULL,
      display_name      TEXT NOT NULL DEFAULT '',
      status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      locale            TEXT NOT NULL DEFAULT 'th' CHECK (locale IN ('th', 'en')),
      settings          TEXT NOT NULL DEFAULT '{}',
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    );
  `);
  if (old) {
    db.prepare(
      `INSERT INTO users (id, email, email_verified_at, password_hash, locale, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(ownerId, PLACEHOLDER_EMAIL, old.created_at, old.password_hash, old.locale, old.settings, old.created_at, old.updated_at);
  }
  db.exec('DROP TABLE users_v1');

  const owner = old ? ownerId : null;

  // notes + items: add user_id (rebuild, since SQLite cannot add a NOT NULL foreign key column)
  db.exec(`
    ALTER TABLE notes RENAME TO notes_v1;
    CREATE TABLE notes (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      kind        TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'todo')),
      title       TEXT NOT NULL DEFAULT '',
      body        TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('inbox', 'active')),
      position    TEXT NOT NULL,
      meta        TEXT NOT NULL DEFAULT '{}',
      version     INTEGER NOT NULL DEFAULT 1,
      server_seq  INTEGER NOT NULL,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT
    );
    ALTER TABLE todo_items RENAME TO todo_items_v1;
    CREATE TABLE todo_items (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      note_id     TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
      text        TEXT NOT NULL DEFAULT '',
      done        INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
      done_at     TEXT,
      position    TEXT NOT NULL,
      version     INTEGER NOT NULL DEFAULT 1,
      server_seq  INTEGER NOT NULL,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT
    );
  `);
  if (owner) {
    db.prepare(`INSERT INTO notes SELECT id, ?, kind, title, body, status, position, meta, version, server_seq, created_at, updated_at, deleted_at FROM notes_v1`).run(owner);
    db.prepare(`INSERT INTO todo_items SELECT id, ?, note_id, text, done, done_at, position, version, server_seq, created_at, updated_at, deleted_at FROM todo_items_v1`).run(owner);
  }
  db.exec(`
    DROP TABLE todo_items_v1;
    DROP TABLE notes_v1;
    CREATE INDEX notes_list ON notes (user_id, status, deleted_at, position);
    CREATE INDEX notes_seq ON notes (user_id, server_seq);
    CREATE INDEX items_note ON todo_items (note_id, position);
    CREATE INDEX items_seq ON todo_items (user_id, server_seq);

    DROP TABLE notes_fts;
    CREATE VIRTUAL TABLE notes_fts USING fts5 (
      note_id UNINDEXED, user_id UNINDEXED, title, body, items_text,
      tokenize = 'trigram'
    );

    DROP TABLE sessions;
    CREATE TABLE sessions (
      id            TEXT PRIMARY KEY,
      user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      token_hash    TEXT NOT NULL UNIQUE,
      device_label  TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL,
      last_used_at  TEXT NOT NULL,
      expires_at    TEXT NOT NULL,
      revoked_at    TEXT
    );
    CREATE INDEX sessions_user ON sessions (user_id);

    DROP TABLE login_attempts;
    CREATE TABLE auth_attempts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      kind          TEXT NOT NULL,              -- login | register | forgot | resend
      ip            TEXT NOT NULL,
      email_hash    TEXT,
      attempted_at  TEXT NOT NULL,
      success       INTEGER NOT NULL
    );
    CREATE INDEX auth_attempts_ip ON auth_attempts (kind, ip, attempted_at);
    CREATE INDEX auth_attempts_email ON auth_attempts (kind, email_hash, attempted_at);
    CREATE INDEX auth_attempts_time ON auth_attempts (attempted_at);

    CREATE TABLE email_tokens (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      purpose     TEXT NOT NULL CHECK (purpose IN ('verify_email', 'reset_password', 'change_email')),
      token_hash  TEXT NOT NULL UNIQUE,
      new_email   TEXT,
      expires_at  TEXT NOT NULL,
      used_at     TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX email_tokens_user ON email_tokens (user_id, purpose);

    CREATE TABLE invites (
      code_hash   TEXT PRIMARY KEY,
      created_at  TEXT NOT NULL,
      expires_at  TEXT NOT NULL,
      used_at     TEXT,
      used_by     TEXT REFERENCES users (id) ON DELETE SET NULL
    );

    CREATE TABLE mail_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      to_addr          TEXT NOT NULL,
      template         TEXT NOT NULL,
      locale           TEXT NOT NULL,
      data             TEXT NOT NULL DEFAULT '{}',
      attempts         INTEGER NOT NULL DEFAULT 0,
      next_attempt_at  TEXT NOT NULL,
      sent_at          TEXT,
      last_error       TEXT,
      created_at       TEXT NOT NULL
    );
    CREATE INDEX mail_outbox_due ON mail_outbox (sent_at, next_attempt_at);

    -- Security events. user_id is a plain value (no foreign key) so events outlive deleted accounts.
    CREATE TABLE audit_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     TEXT,
      event       TEXT NOT NULL,
      ip          TEXT,
      detail      TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL
    );
    CREATE INDEX audit_log_user ON audit_log (user_id, created_at);

    ALTER TABLE tombstones RENAME TO tombstones_v1;
    CREATE TABLE tombstones (
      tbl         TEXT NOT NULL,
      id          TEXT NOT NULL,
      user_id     TEXT NOT NULL,
      server_seq  INTEGER NOT NULL,
      purged_at   TEXT NOT NULL,
      PRIMARY KEY (tbl, id)
    );

    DROP TABLE applied_mutations;
    CREATE TABLE applied_mutations (
      user_id     TEXT NOT NULL,
      mid         TEXT NOT NULL,
      result      TEXT NOT NULL,
      applied_at  TEXT NOT NULL,
      PRIMARY KEY (user_id, mid)
    );
  `);
  if (owner) db.prepare('INSERT INTO tombstones SELECT tbl, id, ?, server_seq, purged_at FROM tombstones_v1').run(owner);
  db.exec('DROP TABLE tombstones_v1; CREATE INDEX tombstones_seq ON tombstones (user_id, server_seq);');

  // Rebuild the search index with the owner column.
  db.exec(`
    INSERT INTO notes_fts (note_id, user_id, title, body, items_text)
    SELECT n.id, n.user_id, n.title, n.body,
           COALESCE((SELECT group_concat(text, char(10)) FROM todo_items i WHERE i.note_id = n.id AND i.deleted_at IS NULL), '')
    FROM notes n;
  `);
}

/** Back to one user. Refused when there is more than one account (that would lose data). */
export function down(db: DB): void {
  const users = db.prepare('SELECT * FROM users ORDER BY created_at').all() as Row[];
  if (users.length > 1) throw new Error('Cannot roll back to single-user: more than one account exists');
  const u = users[0];
  db.exec(`
    DROP TABLE audit_log;
    DROP TABLE mail_outbox;
    DROP TABLE invites;
    DROP TABLE email_tokens;
    DROP TABLE auth_attempts;
    CREATE TABLE login_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, attempted_at TEXT NOT NULL, success INTEGER NOT NULL
    );
    CREATE INDEX login_attempts_ip ON login_attempts (ip, attempted_at);
    CREATE INDEX login_attempts_time ON login_attempts (attempted_at);
    DROP TABLE sessions;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, device_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, last_used_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
    );
    DROP TABLE applied_mutations;
    CREATE TABLE applied_mutations (mid TEXT PRIMARY KEY, result TEXT NOT NULL, applied_at TEXT NOT NULL);
    ALTER TABLE tombstones RENAME TO tombstones_v2;
    CREATE TABLE tombstones (tbl TEXT NOT NULL, id TEXT NOT NULL, server_seq INTEGER NOT NULL, purged_at TEXT NOT NULL, PRIMARY KEY (tbl, id));
    INSERT INTO tombstones SELECT tbl, id, server_seq, purged_at FROM tombstones_v2;
    DROP TABLE tombstones_v2;
    CREATE INDEX tombstones_seq ON tombstones (server_seq);

    DROP TABLE notes_fts;
    CREATE VIRTUAL TABLE notes_fts USING fts5 (note_id UNINDEXED, title, body, items_text, tokenize = 'trigram');

    ALTER TABLE todo_items RENAME TO todo_items_v2;
    ALTER TABLE notes RENAME TO notes_v2;
    CREATE TABLE notes (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'todo')),
      title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('inbox', 'active')), position TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1, server_seq INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE TABLE todo_items (
      id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE, text TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), done_at TEXT, position TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, server_seq INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    INSERT INTO notes SELECT id, kind, title, body, status, position, meta, version, server_seq, created_at, updated_at, deleted_at FROM notes_v2;
    INSERT INTO todo_items SELECT id, note_id, text, done, done_at, position, version, server_seq, created_at, updated_at, deleted_at FROM todo_items_v2;
    DROP TABLE todo_items_v2;
    DROP TABLE notes_v2;
    CREATE INDEX notes_list ON notes (status, deleted_at, position);
    CREATE INDEX notes_seq ON notes (server_seq);
    CREATE INDEX items_note ON todo_items (note_id, position);
    CREATE INDEX items_seq ON todo_items (server_seq);
    INSERT INTO notes_fts (note_id, title, body, items_text)
    SELECT n.id, n.title, n.body,
           COALESCE((SELECT group_concat(text, char(10)) FROM todo_items i WHERE i.note_id = n.id AND i.deleted_at IS NULL), '')
    FROM notes n;

    ALTER TABLE users RENAME TO users_v2;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT NOT NULL,
      locale TEXT NOT NULL DEFAULT 'th' CHECK (locale IN ('th', 'en')), settings TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  if (u) {
    db.prepare('INSERT INTO users (id, password_hash, locale, settings, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)').run(
      u.password_hash, u.locale, u.settings, u.created_at, u.updated_at,
    );
  }
  db.exec('DROP TABLE users_v2');
}
