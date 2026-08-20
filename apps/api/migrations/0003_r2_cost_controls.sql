-- 0003_r2_cost_controls.sql
-- R2 cost-controls bookkeeping. All new timestamp columns are unixepoch() SECONDS
-- (decomposition X-2); reports.created_at remains milliseconds and is untouched.

CREATE TABLE IF NOT EXISTS r2_objects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id TEXT,
  object_key TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL,
  object_role TEXT NOT NULL,
  cleanup_run_id TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS r2_objects_report_id_idx ON r2_objects (report_id);
CREATE INDEX IF NOT EXISTS r2_objects_deleted_report_idx ON r2_objects (deleted_at, report_id);
CREATE INDEX IF NOT EXISTS r2_objects_deleted_id_idx ON r2_objects (deleted_at, id);

CREATE TABLE IF NOT EXISTS r2_storage_usage (
  bucket_name TEXT PRIMARY KEY,
  used_bytes INTEGER NOT NULL DEFAULT 0,
  reserved_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS r2_operation_usage (
  period_key TEXT PRIMARY KEY,
  class_a_used INTEGER NOT NULL DEFAULT 0,
  class_b_used INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS r2_compensation_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  job_type TEXT NOT NULL,
  report_id TEXT,
  object_id INTEGER,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  running_since INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS r2_comp_status_next_idx ON r2_compensation_jobs (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS r2_comp_status_report_idx ON r2_compensation_jobs (status, report_id);
CREATE INDEX IF NOT EXISTS r2_comp_status_object_idx ON r2_compensation_jobs (status, object_id);

CREATE TABLE IF NOT EXISTS r2_compensation_applied (
  idempotency_key TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS backfill_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cursor TEXT,
  last_key TEXT,
  walk_sum_bytes INTEGER NOT NULL DEFAULT 0,
  walk_object_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  updated_at INTEGER NOT NULL
);

-- Seed backfill_state so maintenance 503 is active immediately after migration applies.
-- runBackfill (called from scheduled()) will transition pending -> running -> done.
INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at)
VALUES (1, NULL, NULL, 0, 0, 'pending', unixepoch())
ON CONFLICT (id) DO NOTHING;

-- reports additions: all nullable, no default (H-7 — ALTER ADD COLUMN NOT NULL
-- without default fails on a non-empty table, and the existing INSERT omits them).
ALTER TABLE reports ADD COLUMN deleted_at INTEGER;
ALTER TABLE reports ADD COLUMN cleanup_claimed_at INTEGER;
ALTER TABLE reports ADD COLUMN cleanup_claim_id TEXT;
ALTER TABLE reports ADD COLUMN pinned_at INTEGER;
CREATE INDEX IF NOT EXISTS reports_deleted_created_idx ON reports (deleted_at, created_at);

-- Seed ONLY the storage singleton (decomposition Plan A note): its absence is the
-- one condition the state-error preflight checks. r2_operation_usage is seeded
-- per-request by the reservation path, NOT here (period_key advances).
INSERT INTO r2_storage_usage (bucket_name, used_bytes, reserved_bytes, updated_at)
VALUES ('qa-assistant-reports', 0, 0, unixepoch())
ON CONFLICT (bucket_name) DO NOTHING;
