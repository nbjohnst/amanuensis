import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const demoDir = resolve(root, ".demo");
const db = resolve(demoDir, "amanuensis.sqlite");
rmSync(demoDir, { recursive: true, force: true });
mkdirSync(demoDir, { recursive: true });

function run(args, show = false) {
  const result = spawnSync(process.execPath, [resolve(root, "dist/src/cli.js"), ...args], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
  if (show) process.stdout.write(result.stdout);
}

run(["init", "--db", db]);
const fixtures = readdirSync(resolve(root, "fixtures/acceptance"))
  .filter((name) => /^0[1-4]-.*\.json$/.test(name))
  .sort();
for (const fixture of fixtures) {
  run(["apply", "--db", db, "--command", resolve(root, "fixtures/acceptance", fixture)]);
}

// This final invocation is a fresh process and reads only the committed SQLite state.
run(["show", "--db", db], true);
