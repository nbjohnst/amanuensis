import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { openDatabase, readCaptureLedger, readCheckpoint } from "../src/storage.js";
import { projectRoot } from "./helpers.js";

const directory = mkdtempSync(join(tmpdir(), "amanuensis-history-process-"));
const dbPath = join(directory, "history.sqlite");
const cli = resolve(projectRoot, "dist/src/cli.js");
const historyFixtures = resolve(projectRoot, "fixtures/seam-history");
after(() => rmSync(directory, { recursive: true, force: true }));

function run(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: projectRoot, encoding: "utf8" });
}

test("command-v2 process death preserves atomic activation and exactly-once retry", () => {
  assert.equal(run(["init", "--db", dbPath]).status, 0);
  assert.equal(run([
    "apply", "--db", dbPath,
    "--command", resolve(historyFixtures, "01-hold-parent.json"),
  ]).status, 0);

  const before = run([
    "apply", "--db", dbPath,
    "--command", resolve(historyFixtures, "02-descend-occurrence-a.json"),
    "--crash", "before-commit",
  ]);
  assert.equal(before.status, 70);
  let db = openDatabase(dbPath);
  assert.equal(readCheckpoint(db).revision, 1);
  assert.equal(readCaptureLedger(db).occurrences.length, 0);
  assert.equal((db.prepare("SELECT enabled FROM engine_capabilities WHERE capability='seam_history_v1'").get() as { enabled: number }).enabled, 0);
  db.close();

  assert.equal(run([
    "apply", "--db", dbPath,
    "--command", resolve(historyFixtures, "02-descend-occurrence-a.json"),
  ]).status, 0);
  const after = run([
    "apply", "--db", dbPath,
    "--command", resolve(historyFixtures, "03-multiplication.json"),
    "--crash", "after-commit",
  ]);
  assert.equal(after.status, 71);
  const retry = run([
    "apply", "--db", dbPath,
    "--command", resolve(historyFixtures, "03-multiplication.json"),
  ]);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(JSON.parse(retry.stdout).revision, 3);

  db = openDatabase(dbPath);
  assert.equal(readCheckpoint(db).revision, 3);
  assert.equal(readCaptureLedger(db).occurrences.length, 1);
  assert.equal(readCaptureLedger(db).entries.length, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events WHERE command_id='h1-cmd-multiplication'").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM command_receipts WHERE command_id='h1-cmd-multiplication'").get() as { count: number }).count, 1);
  db.close();
});
