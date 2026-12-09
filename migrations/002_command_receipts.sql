CREATE TABLE command_receipts (
  command_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  receipt_json TEXT NOT NULL,
  committed_at TEXT NOT NULL
);

CREATE INDEX events_command_id_idx ON events(command_id);
