-- Milestone C: Per-session persistent variables (chat-level + per-message SL snapshots).

CREATE TABLE IF NOT EXISTS session_variables (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    scope      TEXT NOT NULL CHECK (scope IN ('chat', 'message')),
    message_id TEXT NOT NULL DEFAULT '',
    vars_json  TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, scope, message_id)
);

CREATE INDEX IF NOT EXISTS idx_session_variables_session ON session_variables(session_id, scope);
