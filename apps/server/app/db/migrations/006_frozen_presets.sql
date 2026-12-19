ALTER TABLE sessions ADD COLUMN preset_frozen_json TEXT;
ALTER TABLE sessions ADD COLUMN preset_freeze_error TEXT;

CREATE TRIGGER immutable_session_preset
BEFORE UPDATE OF preset_frozen_json ON sessions
WHEN OLD.preset_frozen_json IS NOT NULL
 AND NEW.preset_frozen_json IS NOT OLD.preset_frozen_json
BEGIN
    SELECT RAISE(ABORT, 'session preset is immutable');
END;
