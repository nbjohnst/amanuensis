import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const cli = resolve(root, "dist/src/cli.js");
const consumer = resolve(root, "dist/src/history-consumer.js");
const fixturesDirectory = resolve(root, "fixtures/seam-history");
const directory = mkdtempSync(join(tmpdir(), "amanuensis-history-acceptance-"));
const database = resolve(directory, "history.sqlite");
const exportPath = resolve(directory, "history-export.json");
const replayDatabase = resolve(directory, "history-replayed.sqlite");
const replayExportPath = resolve(directory, "history-replayed-export.json");

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join("\n"));
  return result.stdout.trim();
}

try {
  const fixtures = readdirSync(fixturesDirectory)
    .filter((name) => /^\d{2}-.*\.json$/.test(name))
    .sort();
  assert.equal(fixtures.length, 10);
  assert.equal(JSON.parse(run(cli, ["init", "--db", database])).revision, 0);

  const receipts = [];
  for (const [index, fixture] of fixtures.entries()) {
    const receipt = JSON.parse(run(cli, [
      "apply", "--db", database,
      "--command", resolve(fixturesDirectory, fixture),
    ]));
    assert.equal(receipt.revision, index + 1, fixture);
    receipts.push(receipt);
  }

  const report = JSON.parse(run(cli, [
    "history", "--db", database,
    "--concept-id", "concept:difference-of-squares",
  ]));
  assert.equal(report.historyReportVersion, 1);
  assert.equal(report.checkpointRevision, 10);
  assert.equal(report.occurrenceFrequency, 2);
  const [occurrenceA, occurrenceB] = report.occurrences;
  assert.equal(occurrenceA.occurrence.occurrenceId, "h1-occurrence-dos-a");
  assert.equal(occurrenceA.occurrence.status, "returned");
  assert.equal(occurrenceA.resolutionRecorded, false);
  assert.deepEqual(
    occurrenceA.entries.slice(0, 3).map((entry) => entry.entryId),
    ["h1-entry-multiplication", "h1-entry-cancellation", "h1-entry-zero-product"],
  );
  assert.equal(occurrenceA.evidence[0].assistance, "prompted");
  assert.equal(occurrenceA.evidence[0].assessment.outcome, "non-qualifying");
  assert.equal(occurrenceA.uncertainties.length, 1);
  assert.equal(occurrenceB.occurrence.occurrenceId, "h1-occurrence-dos-b");
  assert.equal(occurrenceB.occurrence.status, "held");
  assert.equal(occurrenceB.resolutionRecorded, false);
  assert.equal(occurrenceB.uncertainties.length, 1);

  const isolatedContext = JSON.parse(run(cli, [
    "history-context", "--db", database,
    "--occurrence-id", "h1-occurrence-dos-b",
  ]));
  assert.equal(isolatedContext.current.occurrence.occurrenceId, "h1-occurrence-dos-b");
  assert.deepEqual(isolatedContext.ancestorFrames.map((frame) => frame.id), ["h1-frame-parent"]);
  assert.deepEqual(isolatedContext.relatedConceptOccurrences, []);
  const relatedContext = JSON.parse(run(cli, [
    "history-context", "--db", database,
    "--occurrence-id", "h1-occurrence-dos-b",
    "--include-related-concept",
  ]));
  assert.deepEqual(
    relatedContext.relatedConceptOccurrences.map((item) => item.occurrence.occurrenceId),
    ["h1-occurrence-dos-a"],
  );

  run(cli, ["export", "--db", database, "--out", exportPath, "--format-version", "2"]);
  const consumed = JSON.parse(run(consumer, [exportPath]));
  assert.equal(consumed.valid, true);
  assert.equal(consumed.revision, 10);
  assert.equal(consumed.occurrences, 2);
  assert.equal(consumed.entries, 6);

  run(cli, [
    "replay-copy", "--db", database,
    "--copy", replayDatabase,
    "--out", replayExportPath,
    "--format-version", "2",
  ]);
  const original = JSON.parse(readFileSync(exportPath, "utf8"));
  const replayed = JSON.parse(readFileSync(replayExportPath, "utf8"));
  assert.deepEqual(replayed.checkpoint, original.checkpoint);
  assert.deepEqual(replayed.active, original.active);
  assert.deepEqual(replayed.captureLedger, original.captureLedger);

  process.stdout.write(`${JSON.stringify({
    acceptance: "passed",
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
    fixtures: fixtures.length,
    finalRevision: 10,
    conceptFrequency: 2,
    occurrenceAStatus: "returned",
    occurrenceBStatus: "held",
    exportValidated: true,
    mixedVersionReplayEquivalent: true,
    providerContextIsolated: true,
    receiptRevisions: receipts.map((receipt) => receipt.revision),
  }, null, 2)}\n`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
