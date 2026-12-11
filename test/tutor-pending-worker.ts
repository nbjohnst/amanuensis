import { CliTutorCommandBridge } from "../src/tutor/command-bridge.js";
import { TutorAdapterError } from "../src/tutor/errors.js";
import type { Command } from "../src/schema.js";

async function main(): Promise<void> {
  const databasePath = process.argv[2];
  const commandId = process.argv[3];
  const action = process.argv[4] ?? "resume";
  const crashPointArgument = process.argv[5];
  const crashPoint = crashPointArgument === "after-commit" || crashPointArgument === "during-lock-reclamation"
    ? crashPointArgument
    : undefined;
  const cliPath = process.argv[6];
  if (databasePath === undefined || commandId === undefined) throw new Error("database path and command ID are required");
  const command: Command = action === "pause"
    ? {
      commandVersion: 1,
      commandId,
      expectedRevision: 5,
      action: { type: "pause", modality: "visual", nextAction: "Draw four groups of −1." },
    }
    : {
      commandVersion: 1,
      commandId,
      expectedRevision: 4,
      action: { type: "resume" },
    };
  const bridge = cliPath === undefined
    ? new CliTutorCommandBridge(databasePath)
    : new CliTutorCommandBridge(databasePath, cliPath);
  try {
    const receipt = await bridge.apply(command, crashPoint === undefined ? {} : { crashPoint });
    process.stdout.write(`${JSON.stringify({ code: "RECEIPT", receipt })}\n`);
  } catch (error) {
    if (!(error instanceof TutorAdapterError)) throw error;
    process.stdout.write(`${JSON.stringify({ code: error.code })}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
