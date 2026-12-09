import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { projectRoot } from "./helpers.js";

const directory = mkdtempSync(join(tmpdir(), "amanuensis-diagnostics-"));
const cli = resolve(projectRoot, "dist/src/cli.js");
after(() => rmSync(directory, { recursive: true, force: true }));

function run(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: projectRoot, encoding: "utf8" });
}

function command(name: string, value: unknown): string {
  const path = join(directory, name);
  writeFileSync(path, `${JSON.stringify(value)}\n`, "utf8");
  return path;
}

function errorCode(result: ReturnType<typeof run>): string {
  assert.equal(result.status, 1, result.stderr);
  return (JSON.parse(result.stderr) as { code: string }).code;
}

test("CLI emits stable diagnostic codes for rejected commands and persistence failures", () => {
  const dbPath = join(directory, "diagnostics.sqlite");
  assert.equal(run(["init", "--db", dbPath]).status, 0);

  const invalidJsonPath = join(directory, "invalid.json");
  writeFileSync(invalidJsonPath, "{", "utf8");
  assert.equal(errorCode(run(["apply", "--db", dbPath, "--command", invalidJsonPath])), "INVALID_EXTERNAL_JSON");

  const unauthorized = command("unauthorized.json", {
    commandVersion: 1,
    commandId: "cmd-unauthorized",
    expectedRevision: 0,
    action: {
      type: "resolve",
      frameId: "seam-ac-method",
      evidenceId: "evidence:missing",
      learnerAuthorized: false,
    },
  });
  assert.equal(errorCode(run(["apply", "--db", dbPath, "--command", unauthorized])), "LEARNER_AUTHORIZATION_REQUIRED");
  const afterRejectedAuthorization = run(["show", "--db", dbPath]);
  assert.equal(afterRejectedAuthorization.status, 0, afterRejectedAuthorization.stderr);
  assert.equal((JSON.parse(afterRejectedAuthorization.stdout) as { revision: number }).revision, 0);

  const hold = resolve(projectRoot, "fixtures/acceptance/01-hold-ac.json");
  assert.equal(run(["apply", "--db", dbPath, "--command", hold]).status, 0);

  const stale = command("stale.json", {
    commandVersion: 1,
    commandId: "cmd-stale-diagnostic",
    expectedRevision: 0,
    action: { type: "resume" },
  });
  assert.equal(errorCode(run(["apply", "--db", dbPath, "--command", stale])), "STALE_REVISION");

  const illegal = command("illegal.json", {
    commandVersion: 1,
    commandId: "cmd-illegal-diagnostic",
    expectedRevision: 1,
    action: { type: "return", childFrameId: "seam-ac-method" },
  });
  assert.equal(errorCode(run(["apply", "--db", dbPath, "--command", illegal])), "ROOT_CANNOT_RETURN");
  const afterRejectedCommands = run(["show", "--db", dbPath]);
  assert.equal(afterRejectedCommands.status, 0, afterRejectedCommands.stderr);
  assert.equal((JSON.parse(afterRejectedCommands.stdout) as { revision: number }).revision, 1);

  const brokenPath = join(directory, "broken.sqlite");
  assert.equal(run(["init", "--db", brokenPath]).status, 0);
  const broken = new Database(brokenPath);
  broken.exec("DROP TABLE checkpoint");
  broken.close();
  assert.equal(errorCode(run(["show", "--db", brokenPath])), "PERSISTENCE_FAILURE");
});
