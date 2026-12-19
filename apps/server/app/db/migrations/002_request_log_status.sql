-- 002_request_log_status.sql
--
-- M1's /api/logs contract needs a status per turn (running / done / cancelled /
-- error). request_logs had no such column and `error` cannot express "running",
-- so this adds one column to an existing table -- no new table, no change to
-- 001_init.sql.

ALTER TABLE request_logs ADD COLUMN status TEXT NOT NULL DEFAULT 'running';

PRAGMA user_version = 2;
