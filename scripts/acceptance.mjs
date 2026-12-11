import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const cli = resolve(root, "dist/src/cli.js");
const consumer = resolve(root, "dist/src/history-consumer.js");
const fixturesDirectory = resolve(root, "fixtures/acceptance");
const validationDirectory = mkdtempSync(join(tmpdir(), "amanuensis-validation-"));
const database = resolve(validationDirectory, "state.sqlite");
const exportPath = resolve(validationDirectory, "export.json");
const replayDatabase = resolve(validationDirectory, "replayed.sqlite");
const replayExportPath = resolve(validationDirectory, "replayed-export.json");

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join("\n"));
  return result.stdout.trim();
}

function show() {
  return JSON.parse(run(cli, ["show", "--db", database]));
}

try {
  const fixtures = readdirSync(fixturesDirectory)
    .filter((name) => /^\d{2}-.*\.json$/.test(name))
    .sort();
  assert.equal(fixtures.length, 12, "The acceptance sequence must contain exactly 12 ordered fixtures.");

  const initialized = JSON.parse(run(cli, ["init", "--db", database]));
  assert.equal(initialized.revision, 0);

  for (const [index, fixture] of fixtures.entries()) {
    const receipt = JSON.parse(run(cli, [
      "apply",
      "--db", database,
      "--command", resolve(fixturesDirectory, fixture),
    ]));
    assert.equal(receipt.revision, index + 1, `${fixture} committed an unexpected revision.`);

    if (index === 3) {
      // This runs in a new process after all writers have closed.
      const restarted = show();
      assert.equal(restarted.revision, 4);
      assert.equal(restarted.activePrompt, "Why is 4 × (−1) negative?");
      assert.deepEqual(restarted.ancestors.map((frame) => frame.id), [
        "seam-ac-method",
        "seam-product-sum",
      ]);
      assert.deepEqual(restarted.returnPath, ["seam-product-sum", "seam-ac-method"]);
      assert.deepEqual(restarted.pause, {
        paused: true,
        modality: "visual",
        nextAction: "Draw four groups of −1.",
      });
      assert.equal(restarted.nextAction, "Draw four groups of −1.");
    }
  }

  const completed = show();
  assert.equal(completed.revision, 12);
  assert.equal(completed.activeFrameId, null);
  assert.equal(completed.pause, null);

  const exportReceipt = JSON.parse(run(cli, ["export", "--db", database, "--out", exportPath]));
  assert.equal(exportReceipt.revision, 12);
  const consumed = JSON.parse(run(consumer, [exportPath]));
  assert.equal(consumed.valid, true);
  assert.equal(consumed.revision, 12);

  const replayReceipt = JSON.parse(run(cli, [
    "replay-copy",
    "--db", database,
    "--copy", replayDatabase,
    "--out", replayExportPath,
  ]));
  assert.equal(replayReceipt.revision, 12);

  const original = JSON.parse(readFileSync(exportPath, "utf8"));
  const replayed = JSON.parse(readFileSync(replayExportPath, "utf8"));
  assert.equal(original.exportVersion, 2);
  assert.equal(replayed.exportVersion, 2);
  assert.equal(replayed.sqlSchemaVersion, original.sqlSchemaVersion);
  assert.deepEqual(replayed.eventFormatVersions, original.eventFormatVersions);
  assert.equal(replayed.captureLedgerVersion, original.captureLedgerVersion);
  assert.equal(replayed.checkpointVersion, original.checkpointVersion);
  assert.deepEqual(replayed.checkpoint, original.checkpoint);
  assert.deepEqual(replayed.active, original.active);

  process.stdout.write(`${JSON.stringify({
    acceptance: "passed",
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
    fixtures: fixtures.length,
    restartRevision: 4,
    finalRevision: 12,
    exportValidated: true,
    replayEquivalent: true,
  }, null, 2)}\n`);
} finally {
  rmSync(validationDirectory, { recursive: true, force: true });
}
