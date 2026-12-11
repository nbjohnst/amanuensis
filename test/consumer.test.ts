import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { validateHandoff } from "../src/consumer.js";
import { createExport } from "../src/export.js";
import { executeCommand, openDatabase } from "../src/storage.js";
import { fixture } from "./helpers.js";

const directories: string[] = [];

function revisionFourExport() {
  const directory = mkdtempSync(join(tmpdir(), "amanuensis-consumer-"));
  directories.push(directory);
  const db = openDatabase(join(directory, "state.sqlite"));
  ["01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json"]
    .forEach((name, index) => executeCommand(db, fixture(name), {
      now: () => `2026-01-01T00:00:0${index + 1}.000Z`,
    }));
  db.exec(`
    DROP TRIGGER events_require_v2_when_seam_history_active;
    DROP TRIGGER events_reject_unsupported_versions;
    DROP INDEX events_event_version_idx;
    DROP TABLE engine_capabilities;
    DELETE FROM schema_migrations WHERE version = 3;
  `);
  const value = createExport(db, () => "2026-02-01T00:00:00.000Z");
  db.close();
  return value;
}

test("legacy export v1 rejects a schema-3 database instead of misreporting schema 2", () => {
  const directory = mkdtempSync(join(tmpdir(), "amanuensis-consumer-current-"));
  directories.push(directory);
  const db = openDatabase(join(directory, "state.sqlite"));
  assert.throws(
    () => createExport(db),
    (error: unknown) => error instanceof Error
      && "code" in error
      && error.code === "EXPORT_SQL_SCHEMA_INCOMPATIBLE",
  );
  db.close();
});

afterEach(() => {
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

test("independent consumer rejects malformed and unsupported exports", () => {
  const valid = revisionFourExport();
  assert.equal(validateHandoff(valid).checkpoint.revision, 4);

  const unsupportedVersions: Array<[string, (value: Record<string, unknown>) => void]> = [
    ["export", (value) => { value.exportVersion = 2; }],
    ["SQL schema", (value) => { value.sqlSchemaVersion = 3; }],
    ["event format", (value) => { value.eventFormatVersion = 2; }],
    ["checkpoint", (value) => { value.checkpointVersion = 2; }],
  ];
  for (const [label, mutate] of unsupportedVersions) {
    const unsupported = structuredClone(valid) as unknown as Record<string, unknown>;
    mutate(unsupported);
    assert.throws(() => validateHandoff(unsupported), { name: "ZodError" }, label);
  }

  const incomplete = structuredClone(valid) as unknown as {
    active: { frame: Record<string, unknown> | null };
  };
  assert.ok(incomplete.active.frame);
  delete incomplete.active.frame.prompt;
  assert.throws(() => validateHandoff(incomplete), { name: "ZodError" });

  assert.throws(() => validateHandoff({ exportVersion: 1 }), { name: "ZodError" });
});

test("independent consumer rejects structurally valid checkpoint inconsistencies", () => {
  const valid = revisionFourExport();

  const changedActive = structuredClone(valid);
  assert.ok(changedActive.active.frame);
  changedActive.active.frame.prompt = "Invented replacement prompt";
  assert.throws(
    () => validateHandoff(changedActive),
    /Active frame content does not match the authoritative checkpoint frame/,
  );

  const changedPause = structuredClone(valid);
  assert.ok(changedPause.checkpoint.pause);
  changedPause.checkpoint.pause.nextAction = "Invented replacement action";
  assert.throws(
    () => validateHandoff(changedPause),
    /Pause next action does not match the active checkpoint frame/,
  );

  const duplicateFrame = structuredClone(valid);
  duplicateFrame.checkpoint.frames.push(structuredClone(duplicateFrame.checkpoint.frames[0]!));
  assert.throws(() => validateHandoff(duplicateFrame), /Duplicate frame ID/);

  const changedAncestors = structuredClone(valid);
  changedAncestors.active.ancestors.reverse();
  assert.throws(
    () => validateHandoff(changedAncestors),
    /Exported ancestors do not match checkpoint frame ancestry/,
  );

  const unknownEvidenceFrame = structuredClone(valid);
  unknownEvidenceFrame.checkpoint.evidence.push({
    id: "evidence:external-corruption",
    frameId: "frame:missing",
    itemVersion: "v1",
    exactItem: "Synthetic corrupted item",
    response: "Synthetic corrupted response",
    assistance: "none",
    rubricVersion: "rubric-v1",
    assessment: {
      factoring: "not-applicable",
      explanation: "not-applicable",
      outcome: "non-qualifying",
    },
    recordedAt: "2026-01-01T00:00:05.000Z",
  });
  assert.throws(
    () => validateHandoff(unknownEvidenceFrame),
    /refers to an unknown frame/,
  );
});
