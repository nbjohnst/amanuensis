import { CliTutorCommandBridge } from "../src/tutor/command-bridge.js";
import { TutorAdapterError } from "../src/tutor/errors.js";
import type { Command } from "../src/schema.js";

async function main(): Promise<void> {
  const databasePath = process.argv[2];
  const commandId = process.argv[3];
  if (databasePath === undefined || commandId === undefined) throw new Error("database path and command ID are required");
  const command: Command = {
    commandVersion: 1,
    commandId,
    expectedRevision: 4,
    action: { type: "resume" },
  };
  try {
    await new CliTutorCommandBridge(databasePath).apply(command, { crashPoint: "after-commit" });
    process.stdout.write(`${JSON.stringify({ code: "UNEXPECTED_RECEIPT" })}\n`);
  } catch (error) {
    if (!(error instanceof TutorAdapterError)) throw error;
    process.stdout.write(`${JSON.stringify({ code: error.code })}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
