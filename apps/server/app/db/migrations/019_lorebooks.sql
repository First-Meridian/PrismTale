-- V2 Milestone B: Dynamic Worldbooks (Lorebooks), session bindings & stateful sticky/cooldown tracking.

CREATE TABLE lorebooks (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope       TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'character', 'persona', 'session')),
  owner_id    TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_lorebooks_scope_owner ON lorebooks(scope, owner_id);

CREATE TABLE lorebook_entries (
  id                  TEXT PRIMARY KEY,
  lorebook_id         TEXT NOT NULL REFERENCES lorebooks(id) ON DELETE CASCADE,
  uid                 INTEGER NOT NULL DEFAULT 0,
  comment             TEXT NOT NULL DEFAULT '',
  content             TEXT NOT NULL DEFAULT '',
  keys_json           TEXT NOT NULL DEFAULT '[]',
  secondary_keys_json TEXT NOT NULL DEFAULT '[]',
  options_json        TEXT NOT NULL DEFAULT '{}',
  enabled             INTEGER NOT NULL DEFAULT 1,
  sort_order          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_lorebook_entries_book ON lorebook_entries(lorebook_id, sort_order, uid);

CREATE TABLE session_lorebooks (
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  lorebook_id TEXT NOT NULL REFERENCES lorebooks(id) ON DELETE CASCADE,
  enabled     INTEGER NOT NULL DEFAULT 1,
  priority    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, lorebook_id)
);

CREATE TABLE session_lore_state (
  session_id          TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  entry_id            TEXT NOT NULL,
  sticky_until_turn   INTEGER NOT NULL DEFAULT 0,
  cooldown_until_turn INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, entry_id)
);
