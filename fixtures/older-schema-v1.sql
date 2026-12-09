CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

INSERT INTO schema_migrations(version, name, applied_at)
VALUES (1, '001_initial.sql', '2025-01-01T00:00:00.000Z');

CREATE TABLE events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  command_id TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL UNIQUE,
  event_version INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE checkpoint (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  checkpoint_version INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO checkpoint(singleton, checkpoint_version, revision, state_json, updated_at)
VALUES (1, 1, 0, '{"checkpointVersion":1,"learnerId":"local-learner","revision":0,"activeFrameId":null,"frames":[],"pause":null,"evidence":[],"resolutions":[]}', '1970-01-01T00:00:00.000Z');
