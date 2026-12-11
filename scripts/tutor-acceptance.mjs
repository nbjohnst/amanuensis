import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const coreCli = resolve(root, "dist/src/cli.js");
const tutorCli = resolve(root, "dist/src/tutor/cli.js");
const fixtureDirectory = resolve(root, "fixtures/tutor");
const directory = mkdtempSync(join(tmpdir(), "amanuensis-tutor-acceptance-"));
const database = resolve(directory, "tutor.sqlite");

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join("\n"));
  return JSON.parse(result.stdout);
}

function tutor(provider, message, extra = []) {
  return run(tutorCli, [
    "--db", database,
    "--provider", provider,
    "--message", message,
    ...extra,
  ]);
}

function approve(previewId) {
  return run(tutorCli, ["--db", database, "--approve", previewId]);
}

try {
  assert.equal(run(coreCli, ["init", "--db", database]).revision, 0);
  const fixtures = readdirSync(fixtureDirectory)
    .filter((name) => /^\d{2}-.*\.json$/.test(name))
    .sort();
  assert.equal(fixtures.length, 4);
  for (const [index, fixture] of fixtures.entries()) {
    const receipt = run(coreCli, [
      "apply", "--db", database,
      "--command", resolve(fixtureDirectory, fixture),
    ]);
    assert.equal(receipt.revision, index + 1);
  }

  const providerAInitial = tutor("mock-a", "");
  assert.equal(providerAInitial.authoritativeBefore.revision, 4);
  assert.equal(providerAInitial.authoritativeAfter.revision, 4);
  assert.equal(providerAInitial.authoritativeBefore.activePrompt, "Why is 4 × (−1) negative?");
  assert.deepEqual(
    providerAInitial.authoritativeBefore.ancestors.map((item) => item.id),
    ["p2-seam-ac-method", "p2-seam-product-sum"],
  );
  assert.deepEqual(providerAInitial.authoritativeBefore.returnPath, ["p2-seam-product-sum", "p2-seam-ac-method"]);
  assert.equal(providerAInitial.authoritativeBefore.pause.modality, "visual");
  assert.equal(providerAInitial.authoritativeBefore.nextAction, "Draw four groups of −1.");
  assert.equal(providerAInitial.committedReceipt, null);

  const resumePreview = tutor("mock-a", "/resume");
  assert.equal(resumePreview.authoritativeAfter.revision, 4);
  assert.equal(resumePreview.committedReceipt, null);
  assert.equal(resumePreview.concreteCommand.expectedRevision, 4);
  const resumed = approve(resumePreview.proposalPreviewId);
  assert.equal(resumed.committedReceipt.revision, 5);
  assert.equal(resumed.authoritativeAfter.pause.paused, false);
  assert.deepEqual(resumed.approvedCommand, resumePreview.concreteCommand);

  const instructionPreview = tutor("mock-a", "/teach");
  assert.equal(instructionPreview.authoritativeAfter.revision, 5);
  assert.equal(instructionPreview.committedReceipt, null);
  const instructed = approve(instructionPreview.proposalPreviewId);
  assert.equal(instructed.committedReceipt.revision, 6);
  assert.equal(instructed.authoritativeAfter.entryCount, 1);
  assert.deepEqual(instructed.approvedCommand, instructionPreview.concreteCommand);

  const learnerResponse = "Four groups of −1 combine to −4, so the product is negative.";
  const evidencePreview = tutor("mock-a", learnerResponse, ["--assistance", "prompted"]);
  assert.equal(evidencePreview.authoritativeAfter.revision, 6);
  assert.equal(evidencePreview.committedReceipt, null);
  assert.equal(evidencePreview.concreteCommand.action.evidence.response, learnerResponse);
  assert.equal(evidencePreview.concreteCommand.action.evidence.assistance, "prompted");
  const evidenced = approve(evidencePreview.proposalPreviewId);
  assert.equal(evidenced.committedReceipt.revision, 7);
  assert.equal(evidenced.authoritativeAfter.activePrompt, "Why is 4 × (−1) negative?");
  assert.deepEqual(evidenced.authoritativeAfter.returnPath, ["p2-seam-product-sum", "p2-seam-ac-method"]);
  assert.equal(evidenced.authoritativeAfter.entryCount, 2);
  assert.equal(evidenced.authoritativeAfter.evidenceCount, 1);
  assert.equal(evidenced.authoritativeAfter.resolutionCount, 0);

  const providerB = tutor("mock-b", "");
  assert.equal(providerB.authoritativeBefore.revision, 7);
  assert.equal(providerB.authoritativeAfter.revision, 7);
  assert.equal(providerB.authoritativeBefore.activePrompt, "Why is 4 × (−1) negative?");
  assert.equal(providerB.authoritativeBefore.occurrenceId, "p2-occurrence-signed-multiplication");
  assert.equal(providerB.authoritativeBefore.entryCount, 2);
  assert.equal(providerB.authoritativeBefore.evidenceCount, 1);
  assert.equal(providerB.authoritativeBefore.resolutionCount, 0);

  const history = run(coreCli, [
    "history-context", "--db", database,
    "--occurrence-id", "p2-occurrence-signed-multiplication",
  ]);
  assert.equal(history.checkpointRevision, 7);
  assert.equal(history.current.entries.length, 2);
  assert.equal(history.current.entries[0].provenance.sourceId, "mock-a");
  assert.equal(history.current.entries[1].exactContent, learnerResponse);
  assert.equal(history.current.entries[1].provenance.sourceType, "learner");
  assert.equal(history.current.evidence[0].response, learnerResponse);
  assert.equal(history.current.evidence[0].assistance, "prompted");
  assert.equal(history.current.evidence[0].assessment.outcome, "non-qualifying");
  assert.equal(history.current.resolutionRecorded, false);
  assert.deepEqual(history.relatedConceptOccurrences, []);

  process.stdout.write(`${JSON.stringify({
    acceptance: "passed",
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
    initialRevision: 4,
    resumeRevision: resumed.committedReceipt.revision,
    instructionRevision: instructed.committedReceipt.revision,
    evidenceRevision: evidenced.committedReceipt.revision,
    activePrompt: providerB.authoritativeBefore.activePrompt,
    ancestorIds: providerB.authoritativeBefore.ancestors.map((item) => item.id),
    returnPath: providerB.authoritativeBefore.returnPath,
    nextAction: providerB.authoritativeBefore.nextAction,
    occurrenceId: providerB.authoritativeBefore.occurrenceId,
    entryCount: providerB.authoritativeBefore.entryCount,
    evidenceCount: providerB.authoritativeBefore.evidenceCount,
    resolutionCount: providerB.authoritativeBefore.resolutionCount,
    providers: [providerAInitial.provider, providerB.provider],
    exactProposalApproval: true,
    liveProviders: false,
  }, null, 2)}\n`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
