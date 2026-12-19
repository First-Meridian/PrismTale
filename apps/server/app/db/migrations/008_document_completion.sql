BEGIN IMMEDIATE;
ALTER TABLE chat_runs ADD COLUMN completion_text TEXT;
PRAGMA user_version = 8;
COMMIT;
