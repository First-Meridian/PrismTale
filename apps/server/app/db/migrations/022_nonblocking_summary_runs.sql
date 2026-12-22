DROP INDEX IF EXISTS idx_one_active_run;
CREATE UNIQUE INDEX idx_one_active_chat_run ON chat_runs(session_id)
  WHERE kind != 'summary' AND status IN ('preparing', 'running', 'stopping');
CREATE UNIQUE INDEX idx_one_active_summary_run ON chat_runs(session_id)
  WHERE kind = 'summary' AND status IN ('preparing', 'running', 'stopping');
PRAGMA user_version = 22;
