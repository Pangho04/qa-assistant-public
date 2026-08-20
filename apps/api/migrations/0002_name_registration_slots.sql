ALTER TABLE installs ADD COLUMN uninstall_token_hash TEXT;
ALTER TABLE installs ADD COLUMN display_name TEXT;
ALTER TABLE installs ADD COLUMN client_registration_id TEXT;
ALTER TABLE installs ADD COLUMN slot_no INTEGER;
ALTER TABLE installs ADD COLUMN install_label TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS installs_active_slot_unique
ON installs (slot_no)
WHERE revoked_at IS NULL AND slot_no IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS installs_client_registration_id_unique
ON installs (client_registration_id)
WHERE client_registration_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS installs_slot_no_range_insert
BEFORE INSERT ON installs
WHEN NEW.slot_no IS NOT NULL AND (NEW.slot_no < 1 OR NEW.slot_no > 15)
BEGIN
  SELECT RAISE(ABORT, 'slot_no must be between 1 and 15');
END;

CREATE TRIGGER IF NOT EXISTS installs_slot_no_range_update
BEFORE UPDATE OF slot_no ON installs
WHEN NEW.slot_no IS NOT NULL AND (NEW.slot_no < 1 OR NEW.slot_no > 15)
BEGIN
  SELECT RAISE(ABORT, 'slot_no must be between 1 and 15');
END;

CREATE INDEX IF NOT EXISTS installs_last_used_at_idx ON installs (last_used_at);
CREATE INDEX IF NOT EXISTS installs_extension_id_idx ON installs (extension_id);

CREATE TABLE IF NOT EXISTS registration_attempts (
  ip_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, window_start)
);

DROP TABLE IF EXISTS invite_codes;
