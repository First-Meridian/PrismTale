BEGIN IMMEDIATE;
CREATE TABLE document_message_revisions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, revision)
);
PRAGMA user_version = 10;
COMMIT;
