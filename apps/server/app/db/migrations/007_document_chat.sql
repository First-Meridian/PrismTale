BEGIN IMMEDIATE;
ALTER TABLE sessions ADD COLUMN document_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_runs ADD COLUMN document_mode INTEGER NOT NULL DEFAULT 0;

CREATE TABLE session_documents (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  jsonl BLOB NOT NULL
);
-- The message index holds UTF-8 byte ranges into the session's JSONL document.
ALTER TABLE messages ADD COLUMN document_offset INTEGER;
ALTER TABLE messages ADD COLUMN document_length INTEGER;

PRAGMA user_version = 7;
COMMIT;
