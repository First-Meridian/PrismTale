-- 001_init.sql -- Loom schema, per ARCHITECTURE.md 5.1.
--
-- All tables land in one migration on purpose: a half-built schema makes every
-- later migration guess what state it is patching. 11 tables here
-- (providers, models, presets, snippets, profiles, sessions, messages,
--  request_logs, regex_rules, mcp_servers, settings).
--
-- Migration bookkeeping uses PRAGMA user_version, not a table: adding
-- schema_migrations would make ".tables" disagree with the documented count.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE providers (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,              -- openai|anthropic|gemini|openai_compat
  base_url      TEXT,
  api_key_enc   BLOB,                       -- Fernet encrypted, key from LOOM_SECRET
  headers_json  TEXT DEFAULT '{}',
  caps_json     TEXT DEFAULT '{}',          -- probed overrides
  created_at    INTEGER NOT NULL
);

CREATE TABLE models (
  id          TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  display_name TEXT,
  caps_json   TEXT NOT NULL DEFAULT '{}',
  ctx_window  INTEGER,
  max_output  INTEGER,
  UNIQUE(provider_id, name)
);

CREATE TABLE presets (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  spec_json  TEXT NOT NULL,                 -- loom.pipeline/1
  version    INTEGER NOT NULL DEFAULT 1,
  lineage_id TEXT,                          -- shared by all versions of one preset
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_presets_lineage ON presets(lineage_id, version DESC);

CREATE TABLE snippets (                     -- reusable fragment library
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  tags_json TEXT DEFAULT '[]',
  frag_json TEXT NOT NULL,                  -- Fragment
  created_at INTEGER NOT NULL
);

CREATE TABLE profiles (                     -- session template: preset + vars + personas
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  preset_id     TEXT NOT NULL REFERENCES presets(id),
  vars_json     TEXT DEFAULT '{}',
  char_name     TEXT,
  user_name     TEXT,
  overrides_json TEXT DEFAULT '{}'          -- may only disable non-locked fragments
);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  profile_id  TEXT REFERENCES profiles(id),
  provider_id TEXT REFERENCES providers(id),
  model_name  TEXT,
  title       TEXT,
  params_json TEXT DEFAULT '{}',
  preset_snapshot_json TEXT,                -- pipeline frozen at session start
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE messages (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  meta_json  TEXT DEFAULT '{}',             -- tool_calls / usage / model / edit history
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_messages ON messages(session_id, seq);

CREATE TABLE request_logs (
  id               TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  turn             INTEGER NOT NULL,
  provider_id      TEXT,
  model_name       TEXT,
  request_json     TEXT NOT NULL,           -- assembled logical payload + params + tools
  response_json    TEXT,                    -- final text + tool round-trips
  assemble_report  TEXT,                    -- per-block chars/token/skipped/unknown
  prompt_tokens    INTEGER,
  completion_tokens INTEGER,
  latency_ms       INTEGER,
  error            TEXT,
  created_at       INTEGER NOT NULL
);

CREATE TABLE regex_rules (                  -- standalone, shareable across presets
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  find       TEXT NOT NULL,
  replace    TEXT NOT NULL,
  placement  TEXT DEFAULT '[2]',
  enabled    INTEGER DEFAULT 0,
  scope      TEXT DEFAULT 'global'          -- global | preset:<id>
);

CREATE TABLE mcp_servers (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  transport TEXT NOT NULL,                  -- stdio | sse
  command   TEXT,
  args_json TEXT,
  url       TEXT,
  enabled   INTEGER DEFAULT 1
);

CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);

PRAGMA user_version = 1;
