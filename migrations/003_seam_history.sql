CREATE TABLE engine_capabilities (
  capability TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

INSERT INTO engine_capabilities(capability, enabled)
VALUES ('seam_history_v1', 0);

CREATE TRIGGER events_reject_unsupported_versions
BEFORE INSERT ON events
WHEN NEW.event_version NOT IN (1, 2)
BEGIN
  SELECT RAISE(ABORT, 'UNSUPPORTED_EVENT_VERSION');
END;

CREATE TRIGGER events_require_v2_when_seam_history_active
BEFORE INSERT ON events
WHEN (
  SELECT enabled
  FROM engine_capabilities
  WHERE capability = 'seam_history_v1'
) = 1 AND NEW.event_version <> 2
BEGIN
  SELECT RAISE(ABORT, 'SEAM_HISTORY_REQUIRES_EVENT_V2');
END;

CREATE INDEX events_event_version_idx ON events(event_version);
