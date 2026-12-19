ALTER TABLE sessions ADD COLUMN pinned_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_sessions_pinned_updated ON sessions(pinned_at DESC, updated_at DESC);
