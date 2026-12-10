import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { createHistoryExport } from "../src/export.js";
import { executeCommand, openDatabase, readCheckpoint, readEvents, rebuildCheckpoint, schemaVersion } from "../src/storage.js";
import { fixture, projectRoot } from "./helpers.js";

const directories: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "amanuensis-"));
  directories.push(dir);
  return dir;
}
afterEach(() => {
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

test("idempotency lookup precedes revision and every failed command leaves state untouched", () => {
  const db = openDatabase(join(tempDir(), "state.sqlite"));
  const times = ["2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z"];
  const receipt = executeCommand(db, fixture("01-hold-ac.json"), { now: () => times[0]! });
  assert.deepEqual(executeCommand(db, fixture("01-hold-ac.json"), { now: () => times[1]! }), receipt);

  const baseline = readCheckpoint(db);
  const counts = () => ({
    events: (db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }).count,
    receipts: (db.prepare("SELECT COUNT(*) AS count FROM command_receipts").get() as { count: number }).count,
  });
  assert.deepEqual(counts(), { events: 1, receipts: 1 });

  const reused = structuredClone(fixture("01-hold-ac.json")) as Record<string, unknown>;
  reused.expectedRevision = 99;
  assert.throws(() => executeCommand(db, reused), { message: /already used with different content/ });
  assert.throws(() => executeCommand(db, {
    commandVersion: 1,
    commandId: "cmd-new-stale",
    expectedRevision: 0,
    action: { type: "resume" },
  }), { message: /current revision is 1/ });
  assert.throws(() => executeCommand(db, {
    commandVersion: 1,
    commandId: "cmd-illegal-return",
    expectedRevision: 1,
    action: { type: "return", childFrameId: "seam-ac-method" },
  }), { message: /root seam has no parent/ });
  assert.throws(() => executeCommand(db, {
    commandVersion: 1,
    commandId: "cmd-invalid-external",
    expectedRevision: 1,
    action: { type: "resume" },
    untrustedExtraField: true,
  }), { name: "ZodError" });

  assert.deepEqual(readCheckpoint(db), baseline);
  assert.deepEqual(counts(), { events: 1, receipts: 1 });
  db.close();
});

test("older schema fixture migrates forward using plain SQL", () => {
  const path = join(tempDir(), "old.sqlite");
  const raw = new Database(path);
  raw.exec(readFileSync(resolve(projectRoot, "fixtures/older-schema-v1.sql"), "utf8"));
  raw.close();
  const db = openDatabase(path);
  assert.equal(schemaVersion(db), 3);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='command_receipts'").get());
  db.close();
});

test("migration failure rolls back all DDL and leaves the prior schema version intact", () => {
  const path = join(tempDir(), "migration-failure.sqlite");
  const raw = new Database(path);
  raw.exec(readFileSync(resolve(projectRoot, "fixtures/older-schema-v1.sql"), "utf8"));
  raw.exec(`
    CREATE TABLE migration_collision (id INTEGER PRIMARY KEY);
    CREATE INDEX events_command_id_idx ON migration_collision(id);
  `);
  raw.close();

  assert.throws(() => openDatabase(path), /already exists/);

  const inspected = new Database(path, { readonly: true });
  assert.equal(
    (inspected.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version,
    1,
  );
  assert.equal(
    inspected.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='command_receipts'").get(),
    undefined,
  );
  inspected.close();
});

test("migration preserves a populated version-1 history and replayed checkpoint", () => {
  const path = join(tempDir(), "history-v1.sqlite");
  let db = openDatabase(path);
  ["01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json"]
    .forEach((name, index) => executeCommand(db, fixture(name), {
      now: () => `2026-01-01T00:00:0${index + 1}.000Z`,
    }));
  const baseline = readCheckpoint(db);
  db.close();

  const downgraded = new Database(path);
  downgraded.exec(`
    DROP INDEX events_command_id_idx;
    DROP TABLE command_receipts;
    DELETE FROM schema_migrations WHERE version = 2;
  `);
  downgraded.close();

  db = openDatabase(path);
  assert.equal(schemaVersion(db), 3);
  assert.deepEqual(readCheckpoint(db), baseline);
  assert.deepEqual(rebuildCheckpoint(db), baseline);
  db.close();
});

test("read-only access rejects unsupported SQL and checkpoint versions explicitly", () => {
  const sqlPath = join(tempDir(), "future-sql.sqlite");
  let db = openDatabase(sqlPath);
  db.prepare("INSERT INTO schema_migrations(version, name, applied_at) VALUES (4, '004_future.sql', ?)")
    .run("2026-01-01T00:00:00.000Z");
  db.close();
  assert.throws(
    () => openDatabase(sqlPath, { readonly: true, migrate: false }),
    (error: unknown) => error instanceof Error
      && "code" in error
      && error.code === "SCHEMA_VERSION_MISMATCH",
  );

  const checkpointPath = join(tempDir(), "future-checkpoint.sqlite");
  db = openDatabase(checkpointPath);
  db.prepare("UPDATE checkpoint SET checkpoint_version = 2, state_json = ? WHERE singleton = 1")
    .run(JSON.stringify({ checkpointVersion: 2 }));
  assert.throws(
    () => readCheckpoint(db),
    (error: unknown) => error instanceof Error
      && "code" in error
      && error.code === "UNSUPPORTED_CHECKPOINT_VERSION",
  );
  db.close();
});

test("event replay rebuilds an identical checkpoint and rejects unknown versions", async () => {
  const dir = tempDir();
  const sourcePath = join(dir, "source.sqlite");
  const copyPath = join(dir, "copy.sqlite");
  const source = openDatabase(sourcePath);
  const names = [
    "01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json",
    "05-resume.json", "06-evidence-sign.json", "07-return-to-integers.json", "08-evidence-pair.json",
    "09-return-to-ac.json", "10-assisted-original.json", "11-unhinted-transfer.json", "12-resolve-ac.json",
  ];
  names.forEach((name, index) => executeCommand(source, fixture(name), {
    now: () => `2026-01-01T00:00:${String(index + 1).padStart(2, "0")}.000Z`,
  }));
  const original = createHistoryExport(source, () => "2026-02-01T00:00:00.000Z");
  await source.backup(copyPath);
  source.close();

  const copy = openDatabase(copyPath);
  copy.prepare("UPDATE checkpoint SET revision = 0, state_json = ? WHERE singleton = 1").run(JSON.stringify({
    checkpointVersion: 1,
    learnerId: "local-learner",
    revision: 0,
    activeFrameId: null,
    frames: [],
    pause: null,
    evidence: [],
    resolutions: [],
  }));
  rebuildCheckpoint(copy);
  const replayed = createHistoryExport(copy, () => "2026-02-01T00:00:00.000Z");
  assert.deepEqual(replayed, original);

  const first = readEvents(copy)[0]!;
  copy.prepare("UPDATE events SET payload_json = ? WHERE sequence = 1")
    .run(JSON.stringify({ ...first, eventVersion: 999 }));
  assert.throws(() => readEvents(copy), { message: /event version 999/ });
  copy.close();
});

test("corrupted event rows are rejected without altering the checkpoint projection", () => {
  const db = openDatabase(join(tempDir(), "corrupt-events.sqlite"));
  executeCommand(db, fixture("01-hold-ac.json"), { now: () => "2026-01-01T00:00:01.000Z" });
  const baseline = readCheckpoint(db);
  const original = db.prepare("SELECT payload_json, event_type FROM events WHERE sequence = 1").get() as {
    payload_json: string;
    event_type: string;
  };

  db.prepare("UPDATE events SET payload_json = ? WHERE sequence = 1").run("{");
  assert.throws(
    () => rebuildCheckpoint(db),
    (error: unknown) => error instanceof Error
      && "code" in error
      && error.code === "CORRUPT_EVENT_RECORD",
  );
  assert.deepEqual(readCheckpoint(db), baseline);

  db.prepare("UPDATE events SET payload_json = ? WHERE sequence = 1")
    .run(JSON.stringify({ eventVersion: 1 }));
  assert.throws(
    () => rebuildCheckpoint(db),
    (error: unknown) => error instanceof Error
      && "code" in error
      && error.code === "CORRUPT_EVENT_RECORD",
  );
  assert.deepEqual(readCheckpoint(db), baseline);

  db.prepare("UPDATE events SET payload_json = ?, event_type = ? WHERE sequence = 1")
    .run(original.payload_json, "resume");
  assert.throws(
    () => rebuildCheckpoint(db),
    (error: unknown) => error instanceof Error
      && "code" in error
      && error.code === "EVENT_RECORD_MISMATCH",
  );
  assert.deepEqual(readCheckpoint(db), baseline);

  db.prepare("UPDATE events SET event_type = ? WHERE sequence = 1").run(original.event_type);
  assert.deepEqual(rebuildCheckpoint(db), baseline);
  db.close();
});
