ALTER TABLE providers ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE messages ADD COLUMN reply_to_id TEXT REFERENCES messages(id);
ALTER TABLE messages ADD COLUMN selected INTEGER NOT NULL DEFAULT 1;
ALTER TABLE messages ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0;

UPDATE messages SET reply_to_id = (
  SELECT u.id FROM messages u WHERE u.session_id = messages.session_id
    AND u.role = 'user' AND u.seq < messages.seq ORDER BY u.seq DESC LIMIT 1
) WHERE role = 'assistant';
UPDATE messages SET selected = 0 WHERE json_extract(meta_json, '$.superseded_at') IS NOT NULL;
CREATE INDEX idx_message_variants ON messages(session_id, reply_to_id);

CREATE TABLE chat_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  body_json TEXT NOT NULL,
  user_message_id TEXT REFERENCES messages(id),
  message_id TEXT REFERENCES messages(id),
  status TEXT NOT NULL,
  error TEXT,
  error_code TEXT,
  retryable INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_one_active_run ON chat_runs(session_id)
  WHERE status IN ('preparing', 'running', 'stopping');
CREATE INDEX idx_runs_session ON chat_runs(session_id, created_at);
CREATE TABLE chat_run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX idx_run_events ON chat_run_events(run_id, id);
PRAGMA user_version = 4;
