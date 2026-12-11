import { spawnSync } from "node:child_process";
import { access, writeFile } from "node:fs/promises";

async function main(): Promise<void> {
  const readyPath = process.env.AMANUENSIS_TEST_GATE_READY;
  const releasePath = process.env.AMANUENSIS_TEST_GATE_RELEASE;
  const coreCli = process.env.AMANUENSIS_TEST_CORE_CLI;
  if (readyPath === undefined || releasePath === undefined || coreCli === undefined) {
    throw new Error("test gate configuration is incomplete");
  }
  await writeFile(readyPath, "ready\n", "utf8");
  for (;;) {
    try {
      await access(releasePath);
      break;
    } catch {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
    }
  }
  const result = spawnSync(process.execPath, [coreCli, ...process.argv.slice(2)], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  process.exitCode = result.status ?? 1;
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
