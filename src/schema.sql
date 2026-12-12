-- Helpdesk schema (SQLite). Applied on start-up; every statement is idempotent.
-- Timestamps are ISO-8601 UTC strings, which sort and compare correctly as text.

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('requester', 'agent', 'admin')),
  department    TEXT,
  created_at    TEXT    NOT NULL
);

-- Only a SHA-256 hash of each session token is stored, so a leaked database can't be used to log in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL,
  expires_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
  id                INTEGER PRIMARY KEY,
  subject           TEXT    NOT NULL,
  description       TEXT    NOT NULL,
  category          TEXT    NOT NULL CHECK (category IN ('hardware', 'software', 'network', 'access', 'other')),
  priority          TEXT    NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status            TEXT    NOT NULL DEFAULT 'open'
                            CHECK (status IN ('open', 'in_progress', 'waiting_on_user', 'resolved', 'closed')),
  requester_id      INTEGER NOT NULL REFERENCES users(id),
  assignee_id       INTEGER REFERENCES users(id),
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL,
  due_at            TEXT    NOT NULL,   -- SLA resolution target, from priority
  first_response_at TEXT,               -- first public reply from IT
  resolved_at       TEXT
);

CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id  INTEGER NOT NULL REFERENCES users(id),
  body       TEXT    NOT NULL,
  internal   INTEGER NOT NULL DEFAULT 0 CHECK (internal IN (0, 1)),  -- 1 = agents only
  created_at TEXT    NOT NULL
);

-- Audit trail: who changed what, and when.
CREATE TABLE IF NOT EXISTS ticket_events (
  id         INTEGER PRIMARY KEY,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  actor_id   INTEGER NOT NULL REFERENCES users(id),
  field      TEXT    NOT NULL,
  old_value  TEXT,
  new_value  TEXT,
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_tickets_status_priority ON tickets (status, priority);
CREATE INDEX IF NOT EXISTS ix_tickets_requester       ON tickets (requester_id, created_at);
CREATE INDEX IF NOT EXISTS ix_tickets_assignee        ON tickets (assignee_id, status);
CREATE INDEX IF NOT EXISTS ix_tickets_due             ON tickets (due_at) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_comments_ticket         ON comments (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS ix_events_ticket           ON ticket_events (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS ix_sessions_expiry         ON sessions (expires_at);
