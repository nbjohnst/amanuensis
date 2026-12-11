import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { validateHistoryHandoff } from "../src/history-consumer.js";
import { createHistoryExport } from "../src/export.js";
import { createHistoryContext, createHistoryReport } from "../src/history-report.js";
import { commandV2Schema } from "../src/history-schema.js";
import { replayLedger } from "../src/history.js";
import {
  executeCommand,
  openDatabase,
  readCaptureLedger,
  readCheckpoint,
  readEvents,
  schemaVersion,
} from "../src/storage.js";
import { commandSchema } from "../src/schema.js";
import { fixture, historyFixture } from "./helpers.js";

const directories: string[] = [];
const historyNames = [
  "01-hold-parent.json",
  "02-descend-occurrence-a.json",
  "03-multiplication.json",
  "04-cancellation.json",
  "05-zero-product.json",
  "06-assisted-answer.json",
  "07-uncertainty.json",
  "08-return-a.json",
  "09-descend-occurrence-b.json",
  "10-identify-b.json",
] as const;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "amanuensis-history-test-"));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true });
});

function populateHistory(db: Database.Database): void {
  historyNames.forEach((name, index) => executeCommand(db, historyFixture(name), {
    now: () => `2026-12-10T10:00:${String(index + 1).padStart(2, "0")}.000Z`,
  }));
}

function persistentSnapshot(db: Database.Database) {
  return {
    checkpoint: readCheckpoint(db),
    events: db.prepare("SELECT * FROM events ORDER BY sequence").all(),
    receipts: db.prepare("SELECT * FROM command_receipts ORDER BY command_id").all(),
    capability: db.prepare("SELECT * FROM engine_capabilities ORDER BY capability").all(),
  };
}

test("published v1 command schema remains immutable while command v2 is independently validated", () => {
  assert.equal(commandSchema.safeParse(fixture("01-hold-ac.json")).success, true);
  assert.equal(commandSchema.safeParse(historyFixture("02-descend-occurrence-a.json")).success, false);
  assert.equal(commandV2Schema.safeParse(historyFixture("02-descend-occurrence-a.json")).success, true);
  assert.equal(commandV2Schema.safeParse(fixture("01-hold-ac.json")).success, false);
});

test("mixed-version replay reconstructs two independent occurrences without promoting mastery", () => {
  const db = openDatabase(join(tempDir(), "mixed.sqlite"));
  populateHistory(db);
  const events = readEvents(db);
  assert.equal(events[0]?.eventVersion, 1);
  assert.ok(events.slice(1).every((event) => event.eventVersion === 2));

  const replayed = replayLedger(events);
  assert.deepEqual(replayed.checkpoint, readCheckpoint(db));
  assert.deepEqual(replayed.captureLedger, readCaptureLedger(db));
  const report = createHistoryReport(replayed.checkpoint, replayed.captureLedger, {
    conceptId: "concept:difference-of-squares",
  });
  assert.equal(report.occurrenceFrequency, 2);
  assert.deepEqual(report.occurrences.map((item) => item.occurrence.occurrenceId), [
    "h1-occurrence-dos-a",
    "h1-occurrence-dos-b",
  ]);
  assert.deepEqual(report.occurrences.map((item) => item.occurrence.frameId), [
    "h1-frame-dos-a",
    "h1-frame-dos-b",
  ]);
  const occurrenceA = report.occurrences[0]!;
  assert.deepEqual(occurrenceA.entries.slice(0, 3).map((entry) => entry.entryId), [
    "h1-entry-multiplication",
    "h1-entry-cancellation",
    "h1-entry-zero-product",
  ]);
  assert.equal(occurrenceA.evidence[0]?.assistance, "prompted");
  assert.equal(occurrenceA.evidence[0]?.assessment.outcome, "non-qualifying");
  assert.equal(occurrenceA.resolutionRecorded, false);
  assert.equal(report.occurrences[1]?.occurrence.status, "held");
  assert.equal(report.occurrences[1]?.resolutionRecorded, false);

  const isolated = createHistoryContext(replayed.checkpoint, replayed.captureLedger, "h1-occurrence-dos-b");
  assert.deepEqual(isolated.relatedConceptOccurrences, []);
  const selected = createHistoryContext(replayed.checkpoint, replayed.captureLedger, "h1-occurrence-dos-b", true);
  assert.deepEqual(selected.relatedConceptOccurrences.map((item) => item.occurrence.occurrenceId), ["h1-occurrence-dos-a"]);
  assert.ok(!JSON.stringify(isolated).includes("h1-entry-multiplication"));
  db.close();
});

test("instructional entries require the active occurrence and cannot bypass a study pause", () => {
  const db = openDatabase(join(tempDir(), "entry-position.sqlite"));
  populateHistory(db);
  const beforeInactive = persistentSnapshot(db);

  const inactive = structuredClone(historyFixture("07-uncertainty.json")) as any;
  inactive.commandId = "h1-cmd-inactive-occurrence-entry";
  inactive.expectedRevision = 10;
  inactive.action.entry.entryId = "h1-entry-inactive-occurrence";
  assert.throws(
    () => executeCommand(db, inactive),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "INACTIVE_OCCURRENCE",
  );
  assert.deepEqual(persistentSnapshot(db), beforeInactive);

  executeCommand(db, {
    commandVersion: 1,
    commandId: "h1-cmd-pause-occurrence-b",
    expectedRevision: 10,
    action: {
      type: "pause",
      modality: "symbolic",
      nextAction: "Expand (x − 4)(x + 4) term by term.",
    },
  }, { now: () => "2026-12-10T10:01:00.000Z" });
  const beforePausedEntry = persistentSnapshot(db);
  const paused = structuredClone(historyFixture("10-identify-b.json")) as any;
  paused.commandId = "h1-cmd-paused-occurrence-entry";
  paused.expectedRevision = 11;
  paused.action.entry.entryId = "h1-entry-paused-occurrence";
  assert.throws(
    () => executeCommand(db, paused),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "PAUSED",
  );
  assert.deepEqual(persistentSnapshot(db), beforePausedEntry);
  db.close();
});

test("evidence-linked entries preserve exact responses and assistance-dependent outcomes", () => {
  const db = openDatabase(join(tempDir(), "evidence-entry-consistency.sqlite"));
  historyNames.slice(0, 5).forEach((name, index) => executeCommand(db, historyFixture(name), {
    now: () => `2026-12-10T10:02:${String(index + 1).padStart(2, "0")}.000Z`,
  }));
  const baseline = persistentSnapshot(db);

  const changedResponse = structuredClone(historyFixture("06-assisted-answer.json")) as any;
  changedResponse.commandId = "h1-cmd-contradictory-response";
  changedResponse.action.entry.exactContent = "x = 3 only";
  assert.throws(
    () => executeCommand(db, changedResponse),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "EVIDENCE_RESPONSE_MISMATCH",
  );
  assert.deepEqual(persistentSnapshot(db), baseline);

  const assistedIndependent = structuredClone(historyFixture("06-assisted-answer.json")) as any;
  assistedIndependent.commandId = "h1-cmd-assisted-independent-outcome";
  assistedIndependent.action.entry.outcomes = ["independent-application"];
  assert.throws(
    () => executeCommand(db, assistedIndependent),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OUTCOME_ASSISTANCE_MISMATCH",
  );
  assert.deepEqual(persistentSnapshot(db), baseline);

  const unassistedPrompted = structuredClone(historyFixture("06-assisted-answer.json")) as any;
  unassistedPrompted.commandId = "h1-cmd-unassisted-prompted-outcome";
  unassistedPrompted.action.evidence.assistance = "none";
  assert.throws(
    () => executeCommand(db, unassistedPrompted),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OUTCOME_ASSISTANCE_MISMATCH",
  );
  assert.deepEqual(persistentSnapshot(db), baseline);

  const incorrectPrompted = structuredClone(historyFixture("06-assisted-answer.json")) as any;
  incorrectPrompted.commandId = "h1-cmd-incorrect-prompted-outcome";
  incorrectPrompted.action.evidence.assessment.factoring = "incorrect";
  incorrectPrompted.action.evidence.assessment.explanation = "incorrect";
  assert.throws(
    () => executeCommand(db, incorrectPrompted),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OUTCOME_ASSESSMENT_MISMATCH",
  );
  assert.deepEqual(persistentSnapshot(db), baseline);

  const unknownPrompted = structuredClone(historyFixture("06-assisted-answer.json")) as any;
  unknownPrompted.commandId = "h1-cmd-unknown-prompted-outcome";
  unknownPrompted.action.evidence.assessment.factoring = "not-applicable";
  unknownPrompted.action.evidence.assessment.explanation = "not-applicable";
  assert.throws(
    () => executeCommand(db, unknownPrompted),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OUTCOME_ASSESSMENT_MISMATCH",
  );
  assert.deepEqual(persistentSnapshot(db), baseline);

  const accepted = executeCommand(db, historyFixture("06-assisted-answer.json"));
  assert.equal(accepted.revision, 6);
  assert.equal(readCheckpoint(db).evidence[0]?.assessment.factoring, "correct");
  assert.equal(readCheckpoint(db).evidence[0]?.assessment.outcome, "non-qualifying");
  db.close();
});

test("history validation failures, stale commands, and direct legacy writes leave all authoritative records unchanged", () => {
  const db = openDatabase(join(tempDir(), "rejections.sqlite"));
  populateHistory(db);
  const baseline = persistentSnapshot(db);

  const duplicateOccurrence = structuredClone(historyFixture("09-descend-occurrence-b.json")) as any;
  duplicateOccurrence.commandId = "h1-cmd-duplicate-occurrence";
  duplicateOccurrence.expectedRevision = 10;
  duplicateOccurrence.action.frame = {
    ...duplicateOccurrence.action.frame,
    id: "h1-frame-duplicate-occurrence",
    parentId: "h1-frame-dos-b",
    prompt: "A third difference-of-squares fracture",
  };
  duplicateOccurrence.action.occurrence = {
    ...duplicateOccurrence.action.occurrence,
    occurrenceId: "h1-occurrence-dos-a",
    frameId: "h1-frame-duplicate-occurrence",
    parentOccurrenceId: "h1-occurrence-dos-b",
    exactFracture: "A third difference-of-squares fracture",
    parentObjective: "Explain the difference-of-squares factorization of x² − 16.",
  };
  assert.throws(() => executeCommand(db, duplicateOccurrence), { message: /already exists/ });

  const duplicateEntry = structuredClone(historyFixture("10-identify-b.json")) as any;
  duplicateEntry.commandId = "h1-cmd-duplicate-entry";
  duplicateEntry.expectedRevision = 10;
  assert.throws(() => executeCommand(db, duplicateEntry), { message: /already exists/ });

  const crossOccurrenceEvidence = structuredClone(historyFixture("10-identify-b.json")) as any;
  crossOccurrenceEvidence.commandId = "h1-cmd-cross-occurrence-evidence";
  crossOccurrenceEvidence.expectedRevision = 10;
  crossOccurrenceEvidence.action.entry.entryId = "h1-entry-cross-occurrence-evidence";
  crossOccurrenceEvidence.action.entry.evidenceId = "h1-evidence-assisted-solutions";
  assert.throws(() => executeCommand(db, crossOccurrenceEvidence), { message: /different occurrence|occurrence frame/ });

  const crossOccurrenceLoop = structuredClone(historyFixture("10-identify-b.json")) as any;
  crossOccurrenceLoop.commandId = "h1-cmd-cross-occurrence-loop";
  crossOccurrenceLoop.expectedRevision = 10;
  crossOccurrenceLoop.action.entry.entryId = "h1-entry-cross-occurrence-loop";
  crossOccurrenceLoop.action.entry.loopId = "h1-loop-cross-occurrence";
  crossOccurrenceLoop.action.entry.parentLoopId = "h1-loop-dos-a";
  assert.throws(() => executeCommand(db, crossOccurrenceLoop), { message: /same occurrence/ });

  const stale = structuredClone(historyFixture("10-identify-b.json")) as any;
  stale.commandId = "h1-cmd-stale-history";
  stale.expectedRevision = 9;
  stale.action.entry.entryId = "h1-entry-stale-history";
  assert.throws(() => executeCommand(db, stale), { message: /current revision is 10/ });

  assert.throws(() => executeCommand(db, {
    commandVersion: 1,
    commandId: "h1-cmd-incomplete-v1-descend",
    expectedRevision: 10,
    action: {
      type: "descend",
      frame: {
        id: "h1-frame-incomplete",
        parentId: "h1-frame-dos-b",
        prompt: "Untracked fracture",
        objective: "Would be history-incomplete",
        knownMisunderstanding: "Missing occurrence metadata",
        abstractionLevel: "test",
        nextAction: "Do not commit",
      },
    },
  }), (error: unknown) => error instanceof Error && "code" in error && error.code === "OCCURRENCE_METADATA_REQUIRED");

  const directEvent = {
    eventVersion: 1,
    eventId: "event:legacy-direct",
    commandId: "legacy-direct",
    revision: 11,
    occurredAt: "2026-12-10T11:00:00.000Z",
    action: { type: "resume" },
  };
  assert.throws(() => db.prepare(`
    INSERT INTO events(event_id, command_id, revision, event_version, event_type, occurred_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    directEvent.eventId,
    directEvent.commandId,
    directEvent.revision,
    directEvent.eventVersion,
    directEvent.action.type,
    directEvent.occurredAt,
    JSON.stringify(directEvent),
  ), /SEAM_HISTORY_REQUIRES_EVENT_V2/);
  assert.deepEqual(persistentSnapshot(db), baseline);
  db.close();
});

test("unknown and contradictory event versions are rejected before replay can replace state", () => {
  assert.throws(() => replayLedger([{ eventVersion: 3 }]), (error: unknown) => error instanceof Error
    && "code" in error
    && error.code === "UNKNOWN_EVENT_VERSION");
  assert.throws(() => replayLedger([{
    eventVersion: 2,
    eventId: "event:incomplete-history",
    commandId: "incomplete-history",
    revision: 1,
    occurredAt: "2026-12-10T11:30:00.000Z",
    operation: {
      type: "legacy-action",
      action: {
        type: "hold",
        frame: {
          id: "frame:incomplete-history",
          parentId: null,
          prompt: "Untracked hold",
          objective: "Must not replay",
          knownMisunderstanding: "Occurrence metadata is absent",
          abstractionLevel: "test",
          nextAction: "Reject the event",
        },
      },
    },
  }]), (error: unknown) => error instanceof Error
    && "code" in error
    && error.code === "HISTORY_INCOMPLETE_NAVIGATION");
});

test("mixed-version replay rejects inactive capture and contradictory evidence history", () => {
  const db = openDatabase(join(tempDir(), "adversarial-replay.sqlite"));
  populateHistory(db);
  const inactiveEvents = structuredClone(readEvents(db)) as any[];
  inactiveEvents[9].operation.entry.occurrenceId = "h1-occurrence-dos-a";
  inactiveEvents[9].operation.entry.loopId = "h1-loop-dos-a";
  assert.throws(
    () => replayLedger(inactiveEvents),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "INACTIVE_OCCURRENCE",
  );

  const contradictoryEvidence = structuredClone(readEvents(db)) as any[];
  contradictoryEvidence[5].operation.entry.exactContent = "x = 3 only";
  assert.throws(
    () => replayLedger(contradictoryEvidence),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "EVIDENCE_RESPONSE_MISMATCH",
  );

  const unsupportedPromptedOutcome = structuredClone(readEvents(db)) as any[];
  unsupportedPromptedOutcome[5].operation.evidence.assessment.factoring = "incorrect";
  unsupportedPromptedOutcome[5].operation.evidence.assessment.explanation = "incorrect";
  assert.throws(
    () => replayLedger(unsupportedPromptedOutcome),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OUTCOME_ASSESSMENT_MISMATCH",
  );
  db.close();
});

test("history activation and retry preserve atomicity across both crash boundaries", () => {
  const db = openDatabase(join(tempDir(), "crash.sqlite"));
  executeCommand(db, historyFixture("01-hold-parent.json"), { now: () => "2026-12-10T12:00:01.000Z" });
  const legacyBaseline = persistentSnapshot(db);
  assert.throws(() => executeCommand(db, historyFixture("02-descend-occurrence-a.json"), {
    now: () => "2026-12-10T12:00:02.000Z",
    crashPoint: "before-commit",
  }), { message: /before-commit/ });
  assert.deepEqual(persistentSnapshot(db), legacyBaseline);

  const occurrenceReceipt = executeCommand(db, historyFixture("02-descend-occurrence-a.json"), {
    now: () => "2026-12-10T12:00:02.000Z",
  });
  assert.equal(occurrenceReceipt.revision, 2);
  assert.equal((db.prepare("SELECT enabled FROM engine_capabilities WHERE capability='seam_history_v1'").get() as { enabled: number }).enabled, 1);

  assert.throws(() => executeCommand(db, historyFixture("03-multiplication.json"), {
    now: () => "2026-12-10T12:00:03.000Z",
    crashPoint: "after-commit",
  }), { message: /after-commit/ });
  const retry = executeCommand(db, historyFixture("03-multiplication.json"), {
    now: () => "2026-12-10T12:01:03.000Z",
  });
  assert.equal(retry.revision, 3);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events WHERE command_id='h1-cmd-multiplication'").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM command_receipts WHERE command_id='h1-cmd-multiplication'").get() as { count: number }).count, 1);
  assert.equal(readCaptureLedger(db).entries.length, 1);
  db.close();
});

test("export v2 is independently validated and rejects corrupted history without database access", () => {
  const db = openDatabase(join(tempDir(), "export.sqlite"));
  populateHistory(db);
  const exported = createHistoryExport(db, () => "2026-12-10T13:00:00.000Z");
  assert.equal(validateHistoryHandoff(exported).captureLedger.occurrences.length, 2);

  const duplicate = structuredClone(exported);
  duplicate.captureLedger.occurrences.push(structuredClone(duplicate.captureLedger.occurrences[0]!));
  assert.throws(() => validateHistoryHandoff(duplicate), /Duplicate occurrence ID/);

  const invalidEvidence = structuredClone(exported);
  invalidEvidence.captureLedger.entries.find((entry) => entry.entryId === "h1-entry-assisted-answer")!.evidenceId = "missing-evidence";
  assert.throws(() => validateHistoryHandoff(invalidEvidence), /invalid evidence reference/);

  const changedResponse = structuredClone(exported);
  changedResponse.captureLedger.entries.find((entry) => entry.entryId === "h1-entry-assisted-answer")!.exactContent = "x = 3 only";
  assert.throws(() => validateHistoryHandoff(changedResponse), /contradicts its linked evidence response/);

  const assistedIndependent = structuredClone(exported);
  assistedIndependent.captureLedger.entries.find((entry) => entry.entryId === "h1-entry-assisted-answer")!.outcomes = ["independent-application"];
  assert.throws(() => validateHistoryHandoff(assistedIndependent), /independent outcome from assisted evidence/);

  const unsupportedPromptedOutcome = structuredClone(exported);
  const promptedEvidence = unsupportedPromptedOutcome.checkpoint.evidence.find(
    (item) => item.id === "h1-evidence-assisted-solutions",
  )!;
  promptedEvidence.assessment.factoring = "incorrect";
  promptedEvidence.assessment.explanation = "incorrect";
  assert.throws(
    () => validateHistoryHandoff(unsupportedPromptedOutcome),
    /prompted correctness without a correct assessment component/,
  );

  const inventedStatus = structuredClone(exported);
  inventedStatus.captureLedger.occurrences[0]!.status = "held";
  assert.throws(() => validateHistoryHandoff(inventedStatus), /status does not match checkpoint navigation/);

  const unsupported = structuredClone(exported) as unknown as { exportVersion: number };
  unsupported.exportVersion = 3;
  assert.throws(() => validateHistoryHandoff(unsupported), { name: "ZodError" });
  db.close();
});

test("migration 3 preserves populated schema-2 bytes and rolls back fully on a late DDL collision", () => {
  const path = join(tempDir(), "schema2.sqlite");
  let db = openDatabase(path);
  ["01-hold-ac.json", "02-descend-integers.json"].forEach((name, index) => executeCommand(db, fixture(name), {
    now: () => `2026-12-10T14:00:0${index + 1}.000Z`,
  }));
  const checkpointBefore = db.prepare("SELECT * FROM checkpoint").get();
  const eventsBefore = db.prepare("SELECT * FROM events ORDER BY sequence").all();
  db.close();

  let raw = new Database(path);
  raw.exec(`
    DROP TRIGGER events_require_v2_when_seam_history_active;
    DROP TRIGGER events_reject_unsupported_versions;
    DROP INDEX events_event_version_idx;
    DROP TABLE engine_capabilities;
    DELETE FROM schema_migrations WHERE version = 3;
  `);
  raw.close();

  db = openDatabase(path);
  assert.equal(schemaVersion(db), 3);
  assert.deepEqual(db.prepare("SELECT * FROM checkpoint").get(), checkpointBefore);
  assert.deepEqual(db.prepare("SELECT * FROM events ORDER BY sequence").all(), eventsBefore);
  assert.deepEqual(replayLedger(readEvents(db)).checkpoint, readCheckpoint(db));
  db.close();

  const failurePath = join(tempDir(), "schema2-failure.sqlite");
  db = openDatabase(failurePath);
  db.close();
  raw = new Database(failurePath);
  raw.exec(`
    DROP TRIGGER events_require_v2_when_seam_history_active;
    DROP TRIGGER events_reject_unsupported_versions;
    DROP INDEX events_event_version_idx;
    DROP TABLE engine_capabilities;
    DELETE FROM schema_migrations WHERE version = 3;
    CREATE TABLE migration3_collision(id INTEGER PRIMARY KEY);
    CREATE INDEX events_event_version_idx ON migration3_collision(id);
  `);
  raw.close();
  assert.throws(() => openDatabase(failurePath), /already exists/);
  const inspected = new Database(failurePath, { readonly: true });
  assert.equal((inspected.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version, 2);
  assert.equal(inspected.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='engine_capabilities'").get(), undefined);
  assert.equal(inspected.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='events_reject_unsupported_versions'").get(), undefined);
  inspected.close();
});
