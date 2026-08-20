CREATE TABLE IF NOT EXISTS installs (
  install_id TEXT PRIMARY KEY,
  install_secret_hash TEXT NOT NULL,
  uninstall_token_hash TEXT,
  display_name TEXT,
  extension_id TEXT NOT NULL,
  client_registration_id TEXT UNIQUE,
  slot_no INTEGER CHECK (slot_no IS NULL OR slot_no BETWEEN 1 AND 15),
  install_label TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS installs_active_slot_unique
ON installs (slot_no)
WHERE revoked_at IS NULL AND slot_no IS NOT NULL;

CREATE INDEX IF NOT EXISTS installs_last_used_at_idx ON installs (last_used_at);
CREATE INDEX IF NOT EXISTS installs_extension_id_idx ON installs (extension_id);

CREATE TABLE IF NOT EXISTS registration_attempts (
  ip_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, window_start)
);

CREATE TABLE IF NOT EXISTS upload_nonces (
  install_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (install_id, nonce)
);

CREATE TABLE IF NOT EXISTS reports (
  report_id TEXT PRIMARY KEY,
  install_id TEXT NOT NULL,
  client_upload_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  packet_key TEXT NOT NULL,
  report_key TEXT NOT NULL,
  screenshot_key TEXT,
  schema_version INTEGER NOT NULL,
  screenshot_content_type TEXT,
  screenshot_byte_length INTEGER,
  project_name TEXT,
  environment TEXT,
  page_url TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  payload_hash TEXT NOT NULL,
  screenshot_hash TEXT,
  deleted_at INTEGER,
  cleanup_claimed_at INTEGER,
  cleanup_claim_id TEXT,
  pinned_at INTEGER,
  UNIQUE (install_id, client_upload_id)
);

CREATE INDEX IF NOT EXISTS reports_expires_at_idx ON reports (expires_at);
CREATE INDEX IF NOT EXISTS reports_status_idx ON reports (status);
CREATE INDEX IF NOT EXISTS reports_install_id_idx ON reports (install_id);
CREATE INDEX IF NOT EXISTS reports_deleted_created_idx ON reports (deleted_at, created_at);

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

-- Seed the storage singleton for fresh DB builds.
INSERT INTO r2_storage_usage (bucket_name, used_bytes, reserved_bytes, updated_at)
VALUES ('qa-assistant-reports', 0, 0, unixepoch())
ON CONFLICT (bucket_name) DO NOTHING;
