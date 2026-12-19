BEGIN IMMEDIATE;
ALTER TABLE chat_run_events ADD COLUMN created_at INTEGER;
PRAGMA user_version = 9;
COMMIT;
