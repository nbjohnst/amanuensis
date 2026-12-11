import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { validateHistoryHandoff } from "../src/history-consumer.js";
import { createHistoryExport } from "../src/export.js";
import { openDatabase, readCheckpoint } from "../src/storage.js";
import { projectRoot } from "./helpers.js";

const dir = mkdtempSync(join(tmpdir(), "amanuensis-acceptance-"));
const dbPath = join(dir, "acceptance.sqlite");
const cli = resolve(projectRoot, "dist/src/cli.js");
after(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: projectRoot, encoding: "utf8" });
}
function command(name: string): string {
  return resolve(projectRoot, "fixtures/acceptance", name);
}

test("real process death before commit has zero effect; death after commit is exactly-once", () => {
  assert.equal(run(["init", "--db", dbPath]).status, 0);

  const before = run(["apply", "--db", dbPath, "--command", command("01-hold-ac.json"), "--crash", "before-commit"]);
  assert.equal(before.status, 70);
  let db = openDatabase(dbPath);
  assert.equal(readCheckpoint(db).revision, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM command_receipts").get() as { count: number }).count, 0);
  db.close();

  assert.equal(run(["apply", "--db", dbPath, "--command", command("01-hold-ac.json")]).status, 0);
  const after = run(["apply", "--db", dbPath, "--command", command("02-descend-integers.json"), "--crash", "after-commit"]);
  assert.equal(after.status, 71);
  const retry = run(["apply", "--db", dbPath, "--command", command("02-descend-integers.json")]);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(JSON.parse(retry.stdout).revision, 2);

  db = openDatabase(dbPath);
  assert.equal(readCheckpoint(db).revision, 2);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM events WHERE command_id = 'cmd-descend-integers'").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM command_receipts WHERE command_id = 'cmd-descend-integers'").get() as { count: number }).count, 1);
  db.close();
});

test("fresh process resumes the exact deepest paused seam from committed local state", () => {
  for (const name of ["03-descend-sign.json", "04-pause-visual.json"]) {
    const result = run(["apply", "--db", dbPath, "--command", command(name)]);
    assert.equal(result.status, 0, result.stderr);
  }
  const restarted = run(["show", "--db", dbPath]);
  assert.equal(restarted.status, 0, restarted.stderr);
  const shown = JSON.parse(restarted.stdout);
  assert.equal(shown.revision, 4);
  assert.equal(shown.activePrompt, "Why is 4 × (−1) negative?");
  assert.deepEqual(shown.ancestors.map((item: { id: string }) => item.id), ["seam-ac-method", "seam-product-sum"]);
  assert.deepEqual(shown.pause, {
    paused: true,
    modality: "visual",
    nextAction: "Draw four groups of −1.",
  });
  assert.deepEqual(shown.returnPath, ["seam-product-sum", "seam-ac-method"]);
  assert.equal(shown.nextAction, "Draw four groups of −1.");

  const db = openDatabase(dbPath, { readonly: true, migrate: false });
  const exported = createHistoryExport(db, () => "2026-12-08T00:00:00.000Z");
  db.close();
  const consumed = validateHistoryHandoff(exported);
  assert.equal(consumed.active.frame?.prompt, "Why is 4 × (−1) negative?");
});
