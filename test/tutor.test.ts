import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { CliTutorCommandBridge } from "../src/tutor/command-bridge.js";
import { TutorAdapterError } from "../src/tutor/errors.js";
import { MockTutorProvider } from "../src/tutor/providers/mock.js";
import { OpenAiTutorProvider } from "../src/tutor/providers/openai.js";
import { GeminiTutorProvider } from "../src/tutor/providers/gemini.js";
import type { TutorProvider } from "../src/tutor/provider.js";
import { TutorSession, type IdFactory } from "../src/tutor/session.js";
import {
  executeCommand,
  openDatabase,
  readCaptureLedger,
  readCheckpoint,
} from "../src/storage.js";
import { fixture, historyFixture, tutorFixture } from "./helpers.js";

const directories: string[] = [];
const tutorFixtureNames = [
  "01-hold-ac.json",
  "02-descend-integers.json",
  "03-descend-signed-occurrence.json",
  "04-pause-visual.json",
] as const;

function tempDatabase(name = "tutor.sqlite"): string {
  const directory = mkdtempSync(join(tmpdir(), "amanuensis-tutor-test-"));
  directories.push(directory);
  return join(directory, name);
}

afterEach(() => {
  while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true });
});

function populateTutor(path: string): void {
  const db = openDatabase(path);
  tutorFixtureNames.forEach((name, index) => executeCommand(db, tutorFixture(name), {
    now: () => `2026-12-10T20:00:0${index + 1}.000Z`,
  }));
  db.close();
}

function idFactory(prefix: string): IdFactory {
  const counts = new Map<string, number>();
  return (kind) => {
    const next = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, next);
    return `${prefix}-${kind}-${next}`;
  };
}

function wire(instructionalText: string, proposal: unknown) {
  return {
    instructionalText,
    proposedActionJson: proposal === null ? null : JSON.stringify(proposal),
  };
}

test("authoritative context distinguishes H1-native and legacy navigation without inventing history", async () => {
  const nativePath = tempDatabase("native.sqlite");
  populateTutor(nativePath);
  const native = await new CliTutorCommandBridge(nativePath).loadContext();
  assert.equal(native.revision, 4);
  assert.equal(native.navigationKind, "h1-native");
  assert.equal(native.activeFrame?.prompt, "Why is 4 × (−1) negative?");
  assert.deepEqual(native.ancestors.map((item) => item.id), ["p2-seam-ac-method", "p2-seam-product-sum"]);
  assert.deepEqual(native.returnPath, ["p2-seam-product-sum", "p2-seam-ac-method"]);
  assert.equal(native.pause.paused, true);
  assert.equal(native.pause.modality, "visual");
  assert.equal(native.nextAction, "Draw four groups of −1.");
  assert.equal(native.occurrenceHistory?.occurrence.occurrenceId, "p2-occurrence-signed-multiplication");

  const legacyPath = tempDatabase("legacy.sqlite");
  const legacyDb = openDatabase(legacyPath);
  ["01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json"]
    .forEach((name, index) => executeCommand(legacyDb, fixture(name), {
      now: () => `2026-12-10T20:01:0${index + 1}.000Z`,
    }));
  legacyDb.close();
  const legacy = await new CliTutorCommandBridge(legacyPath).loadContext();
  assert.equal(legacy.revision, 4);
  assert.equal(legacy.navigationKind, "legacy");
  assert.equal(legacy.occurrenceHistory, null);
  assert.ok(!JSON.stringify(legacy).includes("p2-occurrence-signed-multiplication"));
});

test("context loading excludes unselected related concept history", async () => {
  const path = tempDatabase("isolated.sqlite");
  const db = openDatabase(path);
  [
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
  ].forEach((name, index) => executeCommand(db, historyFixture(name), {
    now: () => `2026-12-10T20:02:${String(index + 1).padStart(2, "0")}.000Z`,
  }));
  db.close();

  const context = await new CliTutorCommandBridge(path).loadContext();
  assert.equal(context.occurrenceHistory?.occurrence.occurrenceId, "h1-occurrence-dos-b");
  assert.ok(!JSON.stringify(context).includes("h1-entry-multiplication"));
  assert.ok(!JSON.stringify(context).includes("h1-occurrence-dos-a"));
});

test("trusted CLI bridge completes resume, instruction, evidence, and fresh-provider recovery", async () => {
  const path = tempDatabase();
  populateTutor(path);
  const sessionA = new TutorSession(
    new CliTutorCommandBridge(path),
    new MockTutorProvider("mock-a"),
    idFactory("provider-a"),
  );

  const readOnly = await sessionA.preview("");
  assert.equal(readOnly.command, null);
  assert.equal(readOnly.contextBefore.revision, 4);

  const resumePreview = await sessionA.preview("/resume");
  assert.ok(resumePreview.command);
  const resumed = await sessionA.executeExact(resumePreview.command);
  assert.equal(resumed.receipt?.revision, 5);
  assert.equal(resumed.contextAfter.pause.paused, false);

  const instructionPreview = await sessionA.preview("/teach");
  assert.ok(instructionPreview.command);
  const instructed = await sessionA.executeExact(instructionPreview.command);
  assert.equal(instructed.receipt?.revision, 6);
  assert.equal(instructed.contextAfter.occurrenceHistory?.entries.length, 1);

  const exactResponse = "Four groups of −1 combine to −4, so 4 × (−1) is negative.";
  const evidencePreview = await sessionA.preview(exactResponse, {
    assistance: "prompted",
  });
  assert.ok(evidencePreview.command);
  const evidenced = await sessionA.executeExact(evidencePreview.command);
  assert.equal(evidenced.receipt?.revision, 7);
  assert.equal(evidenced.contextAfter.activeFrame?.id, "p2-seam-negative-product");
  assert.deepEqual(evidenced.contextAfter.returnPath, ["p2-seam-product-sum", "p2-seam-ac-method"]);
  assert.equal(evidenced.contextAfter.occurrenceHistory?.entries.length, 2);
  assert.equal(evidenced.contextAfter.evidence[0]?.response, exactResponse);
  assert.equal(evidenced.contextAfter.evidence[0]?.assessment.outcome, "non-qualifying");
  assert.equal(evidenced.contextAfter.resolutions.length, 0);

  const sessionB = new TutorSession(new CliTutorCommandBridge(path), new MockTutorProvider("mock-b"));
  const recovered = await sessionB.preview("");
  assert.equal(recovered.providerId, "mock-b");
  assert.equal(recovered.contextBefore.revision, 7);
  assert.equal(recovered.contextBefore.activeFrame?.prompt, "Why is 4 × (−1) negative?");
  assert.equal(recovered.contextBefore.occurrenceHistory?.entries.length, 2);
  assert.equal(recovered.contextBefore.evidence.length, 1);
  assert.equal(recovered.contextBefore.resolutions.length, 0);

  const verifyDb = openDatabase(path, { readonly: true, migrate: false });
  const checkpoint = readCheckpoint(verifyDb);
  const ledger = readCaptureLedger(verifyDb);
  assert.equal(checkpoint.revision, 7);
  assert.equal(checkpoint.activeFrameId, "p2-seam-negative-product");
  assert.equal(checkpoint.resolutions.length, 0);
  assert.equal(ledger.entries[0]?.provenance.sourceId, "mock-a");
  assert.equal(ledger.entries[1]?.exactContent, exactResponse);
  verifyDb.close();
});

test("malformed and unauthorized provider proposals never reach the CLI", async () => {
  const cases: Array<{ name: string; provider: TutorProvider; code: string }> = [
    {
      name: "malformed JSON",
      provider: { id: "bad-json", generate: async () => ({ instructionalText: "No.", proposedActionJson: "{" }) },
      code: "PROVIDER_INVALID_RESPONSE",
    },
    {
      name: "resolve",
      provider: { id: "resolver", generate: async () => wire("Resolve it.", { type: "resolve" }) },
      code: "UNAUTHORIZED_RESOLUTION",
    },
  ];

  for (const item of cases) {
    const path = tempDatabase(`${item.name.replaceAll(" ", "-")}.sqlite`);
    populateTutor(path);
    const session = new TutorSession(new CliTutorCommandBridge(path), item.provider, idFactory(item.provider.id));
    await assert.rejects(
      () => session.preview("learner response", { assistance: "none" }),
      (error: unknown) => error instanceof TutorAdapterError && error.code === item.code,
    );
    const db = openDatabase(path, { readonly: true, migrate: false });
    assert.equal(readCheckpoint(db).revision, 4);
    db.close();
  }
});

test("the trusted host rejects a signed-multiplication mastery claim before CLI submission", async () => {
  const path = tempDatabase("invented-mastery.sqlite");
  populateTutor(path);
  const db = openDatabase(path);
  executeCommand(db, {
    commandVersion: 1,
    commandId: "trusted-resume-before-mastery-test",
    expectedRevision: 4,
    action: { type: "resume" },
  });
  db.close();
  const provider: TutorProvider = {
    id: "mastery-inventor",
    generate: async () => wire("I declare mastery.", {
      type: "record-evidence",
      itemVersion: "signed-multiplication-item-v1",
      rubricVersion: "signed-multiplication-rubric-v1",
      assessment: { factoring: "correct", explanation: "correct", outcome: "qualifying" },
      outcomes: ["independent-explanation"],
    }),
  };
  const session = new TutorSession(new CliTutorCommandBridge(path), provider, idFactory("mastery"));
  await assert.rejects(
    () => session.preview("I think it is negative.", { assistance: "none" }),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "UNAUTHORIZED_MASTERY_CLAIM",
  );
  const verifyDb = openDatabase(path, { readonly: true, migrate: false });
  assert.equal(readCheckpoint(verifyDb).revision, 5);
  assert.equal(readCheckpoint(verifyDb).evidence.length, 0);
  verifyDb.close();
});

test("a stale proposal is rejected without being silently rebased", async () => {
  const path = tempDatabase("stale.sqlite");
  populateTutor(path);
  const racingProvider: TutorProvider = {
    id: "racing-provider",
    generate: async () => {
      const db = openDatabase(path);
      executeCommand(db, {
        commandVersion: 1,
        commandId: "trusted-concurrent-resume",
        expectedRevision: 4,
        action: { type: "resume" },
      });
      db.close();
      return wire("I propose the now-stale resume.", { type: "resume" });
    },
  };
  const session = new TutorSession(new CliTutorCommandBridge(path), racingProvider, idFactory("stale"));
  const preview = await session.preview("/resume");
  assert.ok(preview.command);
  await assert.rejects(
    () => session.executeExact(preview.command!),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "STALE_REVISION",
  );
  const db = openDatabase(path, { readonly: true, migrate: false });
  assert.equal(readCheckpoint(db).revision, 5);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }).count, 5);
  db.close();
});

test("lost acknowledgment preserves the exact command for an idempotent retry", async () => {
  const path = tempDatabase("lost-ack.sqlite");
  populateTutor(path);
  const session = new TutorSession(
    new CliTutorCommandBridge(path),
    new MockTutorProvider("mock-a"),
    idFactory("lost-ack"),
  );
  const preview = await session.preview("/resume");
  assert.ok(preview.command);
  await assert.rejects(
    () => session.executeExact(preview.command!, { crashPoint: "after-commit" }),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "CLI_UNCERTAIN",
  );
  assert.equal(existsSync(`${path}.tutor-pending.json`), true);
  const restartedSession = new TutorSession(
    new CliTutorCommandBridge(path),
    new MockTutorProvider("mock-b"),
  );
  const retry = await restartedSession.retryPending();
  assert.equal(retry.receipt.revision, 5);
  assert.equal(retry.contextAfter.revision, 5);
  assert.equal(existsSync(`${path}.tutor-pending.json`), false);
  const db = openDatabase(path, { readonly: true, migrate: false });
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events WHERE command_id='lost-ack-command-1'").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM command_receipts WHERE command_id='lost-ack-command-1'").get() as { count: number }).count, 1);
  db.close();
});

test("provider failures produce no false receipt or persistent mutation", async () => {
  const path = tempDatabase("provider-failure.sqlite");
  populateTutor(path);
  const provider: TutorProvider = {
    id: "failed-provider",
    generate: async () => {
      throw new TutorAdapterError("PROVIDER_NETWORK", "Provider unavailable.", true);
    },
  };
  const session = new TutorSession(new CliTutorCommandBridge(path), provider);
  await assert.rejects(
    () => session.preview("hello"),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "PROVIDER_NETWORK",
  );
  const db = openDatabase(path, { readonly: true, migrate: false });
  assert.equal(readCheckpoint(db).revision, 4);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM command_receipts").get() as { count: number }).count, 4);
  db.close();
});

test("approval executes the exact preview without regenerating the provider proposal", async () => {
  const path = tempDatabase("exact-approval.sqlite");
  populateTutor(path);
  let providerCalls = 0;
  const provider: TutorProvider = {
    id: "counted-provider",
    generate: async () => {
      providerCalls += 1;
      return wire("Resume the visual study.", { type: "resume" });
    },
  };
  const session = new TutorSession(new CliTutorCommandBridge(path), provider, idFactory("exact"));
  const preview = await session.preview("please continue");
  assert.ok(preview.command);
  assert.equal(preview.command.expectedRevision, 4);
  assert.equal(providerCalls, 1);

  const approvedCommand = structuredClone(preview.command);
  const executed = await session.executeExact(approvedCommand);
  assert.equal(executed.receipt?.commandId, approvedCommand.commandId);
  assert.equal(executed.receipt?.revision, 5);
  assert.equal(providerCalls, 1, "approval must not call the provider again");
});

test("the tutor CLI rejects authorization supplied before a proposal is visible", () => {
  const path = tempDatabase("preauthorization.sqlite");
  populateTutor(path);
  const tutorCli = resolve(import.meta.dirname, "../src/tutor/cli.js");
  const result = spawnSync(process.execPath, [
    tutorCli,
    "--db", path,
    "--provider", "mock-a",
    "--message", "/resume",
    "--authorize",
  ], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 1);
  assert.equal((JSON.parse(result.stderr) as { code: string }).code, "UNSUPPORTED_OPTION");
  const db = openDatabase(path, { readonly: true, migrate: false });
  assert.equal(readCheckpoint(db).revision, 4);
  db.close();
});

interface PendingWorkerOptions {
  action?: "resume" | "pause";
  crashPoint?: "after-commit" | "during-lock-reclamation";
  cliPath?: string;
  environment?: NodeJS.ProcessEnv;
}

interface PendingWorkerResult {
  code: string;
  receipt?: { commandId: string; revision: number };
}

function runPendingWorker(
  databasePath: string,
  commandId: string,
  options: PendingWorkerOptions = {},
): Promise<PendingWorkerResult> {
  const worker = resolve(import.meta.dirname, "tutor-pending-worker.js");
  return new Promise((resolvePromise, reject) => {
    const args = [
      worker,
      databasePath,
      commandId,
      options.action ?? "resume",
      options.crashPoint ?? "none",
    ];
    if (options.cliPath !== undefined) args.push(options.cliPath);
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, ...options.environment },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`pending worker exited ${String(code)}: ${stderr}`));
        return;
      }
      resolvePromise(JSON.parse(stdout) as PendingWorkerResult);
    });
  });
}

test("two tutor processes cannot execute competing commands or overwrite pending recovery", async () => {
  const path = tempDatabase("concurrent-pending.sqlite");
  populateTutor(path);
  const results = await Promise.all([
    runPendingWorker(path, "concurrent-command-a", { crashPoint: "after-commit" }),
    runPendingWorker(path, "concurrent-command-b", { crashPoint: "after-commit" }),
  ]);
  assert.deepEqual(results.map((item) => item.code).sort(), ["CLI_UNCERTAIN", "COMMAND_IN_PROGRESS"]);

  const bridge = new CliTutorCommandBridge(path);
  const pending = await bridge.loadPendingCommand();
  assert.ok(pending);
  assert.ok(["concurrent-command-a", "concurrent-command-b"].includes(pending.commandId));
  const db = openDatabase(path, { readonly: true, migrate: false });
  assert.equal(readCheckpoint(db).revision, 5);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events WHERE command_id IN (?, ?)")
    .get("concurrent-command-a", "concurrent-command-b") as { count: number }).count, 1);
  db.close();

  const recovered = await new TutorSession(bridge, new MockTutorProvider("recovery-host")).retryPending();
  assert.equal(recovered.receipt.commandId, pending.commandId);
  assert.equal(recovered.receipt.revision, 5);
  assert.equal(await bridge.loadPendingCommand(), null);
});

async function waitForFile(path: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (existsSync(path)) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error(`timed out waiting for ${path}`);
}

test("an earlier identical submitter cannot delete a newer process's pending command", async () => {
  const path = tempDatabase("three-process-pending.sqlite");
  populateTutor(path);
  const readyPath = `${path}.gate-ready`;
  const releasePath = `${path}.gate-release`;
  const gateCli = resolve(import.meta.dirname, "tutor-cli-gate.js");
  const coreCli = resolve(import.meta.dirname, "../src/cli.js");

  const processA = runPendingWorker(path, "shared-command-x", {
    cliPath: gateCli,
    environment: {
      AMANUENSIS_TEST_GATE_READY: readyPath,
      AMANUENSIS_TEST_GATE_RELEASE: releasePath,
      AMANUENSIS_TEST_CORE_CLI: coreCli,
    },
  });
  await waitForFile(readyPath);

  const processB = await runPendingWorker(path, "shared-command-x");
  assert.equal(processB.code, "COMMAND_IN_PROGRESS");
  writeFileSync(releasePath, "release\n", "utf8");
  const processAResult = await processA;
  assert.equal(processAResult.code, "RECEIPT");
  assert.equal(processAResult.receipt?.revision, 5);

  const processC = await runPendingWorker(path, "newer-command-y", {
    action: "pause",
    crashPoint: "after-commit",
  });
  assert.equal(processC.code, "CLI_UNCERTAIN");
  const bridge = new CliTutorCommandBridge(path);
  const pending = await bridge.loadPendingCommand();
  assert.equal(pending?.commandId, "newer-command-y");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  assert.equal((await bridge.loadPendingCommand())?.commandId, "newer-command-y");

  const recovered = await new TutorSession(bridge, new MockTutorProvider("recovery-host")).retryPending();
  assert.equal(recovered.receipt.commandId, "newer-command-y");
  assert.equal(recovered.receipt.revision, 6);
  assert.equal(await bridge.loadPendingCommand(), null);
});

test("a dead tutor process's execution lock is reclaimed without discarding pending recovery", async () => {
  const path = tempDatabase("abandoned-executor.sqlite");
  populateTutor(path);
  const exited = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(exited.status, 0);
  const deadPid = Number.parseInt(exited.stdout, 10);
  assert.ok(Number.isInteger(deadPid));
  writeFileSync(`${path}.tutor-executor.lock`, `${JSON.stringify({
    lockVersion: 1,
    token: randomUUID(),
    pid: deadPid,
    commandId: "abandoned-command",
  })}\n`, { encoding: "utf8", mode: 0o600 });

  const bridge = new CliTutorCommandBridge(path);
  const receipt = await bridge.apply({
    commandVersion: 1,
    commandId: "recovered-after-abandoned-lock",
    expectedRevision: 4,
    action: { type: "resume" },
  });
  assert.equal(receipt.revision, 5);
  assert.equal(existsSync(`${path}.tutor-executor.lock`), false);
  assert.equal(existsSync(`${path}.tutor-executor.lock.reaper`), false);
});

test("process death during stale-lock reclamation preserves pending recovery", async () => {
  const path = tempDatabase("abandoned-reaper.sqlite");
  populateTutor(path);
  const command = {
    commandVersion: 1 as const,
    commandId: "reaper-recovery-command",
    expectedRevision: 4,
    action: { type: "resume" as const },
  };
  const bridge = new CliTutorCommandBridge(path);
  await assert.rejects(
    () => bridge.apply(command, { crashPoint: "after-commit" }),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "CLI_UNCERTAIN",
  );
  assert.equal((await bridge.loadPendingCommand())?.commandId, command.commandId);

  const exited = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(exited.status, 0);
  const deadPid = Number.parseInt(exited.stdout, 10);
  writeFileSync(`${path}.tutor-executor.lock`, `${JSON.stringify({
    lockVersion: 1,
    token: randomUUID(),
    pid: deadPid,
    commandId: "stale-before-reaper-crash",
  })}\n`, { encoding: "utf8", mode: 0o600 });

  const worker = resolve(import.meta.dirname, "tutor-pending-worker.js");
  const crashed = spawnSync(process.execPath, [
    worker,
    path,
    command.commandId,
    "resume",
    "during-lock-reclamation",
  ], { encoding: "utf8", windowsHide: true });
  assert.equal(crashed.status, 86);
  const reaperPath = `${path}.tutor-executor.lock.reaper`;
  assert.equal(existsSync(reaperPath), true);
  const abandonedReaper = JSON.parse(readFileSync(reaperPath, "utf8")) as { token: string };
  assert.equal((await bridge.loadPendingCommand())?.commandId, command.commandId);

  const recovered = await new TutorSession(
    new CliTutorCommandBridge(path),
    new MockTutorProvider("recovery-host"),
  ).retryPending();
  assert.equal(recovered.receipt.commandId, command.commandId);
  assert.equal(recovered.receipt.revision, 5);
  assert.equal(await bridge.loadPendingCommand(), null);
  assert.equal(existsSync(`${path}.tutor-executor.lock`), false);
  assert.equal(existsSync(reaperPath), false);
  assert.equal(existsSync(`${path}.tutor-executor.lock.tmp-${abandonedReaper.token}`), false);

  const db = openDatabase(path, { readonly: true, migrate: false });
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events WHERE command_id = ?")
    .get(command.commandId) as { count: number }).count, 1);
  db.close();
});

test("an abandoned reaper never removes an active execution owner", async () => {
  const path = tempDatabase("active-owner-with-reaper.sqlite");
  populateTutor(path);
  const activeToken = randomUUID();
  const activeLock = {
    lockVersion: 1,
    token: activeToken,
    pid: process.pid,
    commandId: "active-owner",
  };
  writeFileSync(`${path}.tutor-executor.lock`, `${JSON.stringify(activeLock)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  writeFileSync(`${path}.tutor-executor.lock.reaper`, `${JSON.stringify({
    lockVersion: 1,
    token: randomUUID(),
    pid: 2147483647,
    commandId: "abandoned-reaper",
  })}\n`, { encoding: "utf8", mode: 0o600 });

  await assert.rejects(
    () => new CliTutorCommandBridge(path).apply({
      commandVersion: 1,
      commandId: "must-not-displace-owner",
      expectedRevision: 4,
      action: { type: "resume" },
    }),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "COMMAND_IN_PROGRESS",
  );
  const persisted = JSON.parse(readFileSync(`${path}.tutor-executor.lock`, "utf8")) as { token: string };
  assert.equal(persisted.token, activeToken);
  assert.equal(existsSync(`${path}.tutor-executor.lock.reaper`), true);
  assert.equal(existsSync(`${path}.tutor-pending.json`), false);
});

test("live adapters are opt-in, stateless, provider-isolated, and share one canonical context", async () => {
  const path = tempDatabase("providers.sqlite");
  populateTutor(path);
  const context = await new CliTutorCommandBridge(path).loadContext();
  let disabledCalls = 0;
  const disabled = new OpenAiTutorProvider({
    apiKey: "secret-openai",
    model: "configured-openai-model",
    live: false,
    fetchFunction: async () => {
      disabledCalls += 1;
      return new Response();
    },
  });
  await assert.rejects(
    () => disabled.generate(context, ""),
    (error: unknown) => error instanceof TutorAdapterError && error.code === "PROVIDER_DISABLED",
  );
  assert.equal(disabledCalls, 0);

  const captured: Array<{ input: string; init: RequestInit }> = [];
  const providerResult = wire("Continue at the active seam.", null);
  const openai = new OpenAiTutorProvider({
    apiKey: "secret-openai",
    model: "configured-openai-model",
    live: true,
    fetchFunction: async (input, init) => {
      captured.push({ input, init });
      return new Response(JSON.stringify({
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(providerResult) }] }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  const gemini = new GeminiTutorProvider({
    apiKey: "secret-gemini",
    model: "configured-gemini-model",
    live: true,
    fetchFunction: async (input, init) => {
      captured.push({ input, init });
      return new Response(JSON.stringify({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify(providerResult) }] }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.deepEqual(await openai.generate(context, ""), providerResult);
  assert.deepEqual(await gemini.generate(context, ""), providerResult);
  assert.equal(captured.length, 2);
  const openaiBody = JSON.parse(String(captured[0]!.init.body));
  const geminiBody = JSON.parse(String(captured[1]!.init.body));
  assert.equal(openaiBody.store, false);
  assert.equal(geminiBody.store, false);
  assert.equal(openaiBody.input, geminiBody.input);
  assert.match(openaiBody.input, /Why is 4 × \(−1\) negative\?/);
  assert.ok(!openaiBody.input.includes("secret-openai"));
  assert.ok(!geminiBody.input.includes("secret-gemini"));
  assert.equal(openaiBody.model, "configured-openai-model");
  assert.equal(geminiBody.model, "configured-gemini-model");
});

test("live provider failures are explicit, sanitized, and never auto-retried", async () => {
  const path = tempDatabase("provider-errors.sqlite");
  populateTutor(path);
  const context = await new CliTutorCommandBridge(path).loadContext();

  const cases: Array<{
    name: string;
    expectedCode: string;
    expectedRetryable: boolean;
    fetchFunction: (input: string, init: RequestInit) => Promise<Response>;
  }> = [
    {
      name: "timeout",
      expectedCode: "PROVIDER_TIMEOUT",
      expectedRetryable: true,
      fetchFunction: async () => { throw new DOMException("secret timeout detail", "TimeoutError"); },
    },
    {
      name: "network",
      expectedCode: "PROVIDER_NETWORK",
      expectedRetryable: true,
      fetchFunction: async () => { throw new Error("secret network detail"); },
    },
    {
      name: "unauthorized",
      expectedCode: "PROVIDER_HTTP",
      expectedRetryable: false,
      fetchFunction: async () => new Response("secret-openai", { status: 401 }),
    },
    {
      name: "rate limit",
      expectedCode: "PROVIDER_HTTP",
      expectedRetryable: true,
      fetchFunction: async () => new Response("secret-openai", { status: 429 }),
    },
    {
      name: "incomplete",
      expectedCode: "PROVIDER_INCOMPLETE",
      expectedRetryable: true,
      fetchFunction: async () => new Response(JSON.stringify({ status: "incomplete", output: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    },
    {
      name: "refusal",
      expectedCode: "PROVIDER_REFUSAL",
      expectedRetryable: false,
      fetchFunction: async () => new Response(JSON.stringify({
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal", refusal: "secret refusal text" }] }],
      }), { status: 200, headers: { "Content-Type": "application/json" } }),
    },
    {
      name: "invalid JSON",
      expectedCode: "PROVIDER_INVALID_RESPONSE",
      expectedRetryable: false,
      fetchFunction: async () => new Response("not-json", { status: 200 }),
    },
  ];

  for (const item of cases) {
    let calls = 0;
    const provider = new OpenAiTutorProvider({
      apiKey: "secret-openai",
      model: "configured-openai-model",
      live: true,
      fetchFunction: async (input, init) => {
        calls += 1;
        return item.fetchFunction(input, init);
      },
    });
    await assert.rejects(
      () => provider.generate(context, item.name),
      (error: unknown) => {
        assert.ok(error instanceof TutorAdapterError);
        assert.equal(error.code, item.expectedCode);
        assert.equal(error.retryable, item.expectedRetryable);
        assert.ok(!error.message.includes("secret-openai"));
        assert.ok(!error.message.includes("secret"));
        return true;
      },
    );
    assert.equal(calls, 1, `${item.name} must not be automatically retried`);
  }
});
