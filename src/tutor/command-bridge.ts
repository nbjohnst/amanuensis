import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { historyContextSchema, historyExportSchema, type CommandV2 } from "../history-schema.js";
import { receiptSchema, type Command, type Receipt } from "../schema.js";
import { buildTutorContext, type TutorContext } from "./context.js";
import { TutorAdapterError } from "./errors.js";

const execFileAsync = promisify(execFile);
export type AnyTutorCommand = Command | CommandV2;

export interface ApplyOptions {
  crashPoint?: "before-commit" | "after-commit";
}

export interface TutorCommandBridge {
  loadContext(): Promise<TutorContext>;
  apply(command: AnyTutorCommand, options?: ApplyOptions): Promise<Receipt>;
}

interface CliError extends Error {
  code?: string | number;
  stdout?: string;
  stderr?: string;
}

function diagnostic(stderr: string | undefined): { code: string; message: string } | undefined {
  if (!stderr) return undefined;
  const lines = stderr.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const raw = JSON.parse(line) as { code?: unknown; message?: unknown };
      if (typeof raw.code === "string" && typeof raw.message === "string") {
        return { code: raw.code, message: raw.message };
      }
    } catch {
      // Continue looking for the CLI's final JSON diagnostic.
    }
  }
  return undefined;
}

export class CliTutorCommandBridge implements TutorCommandBridge {
  private readonly databasePath: string;
  private readonly cliPath: string;

  public constructor(databasePath: string, cliPath = resolve(import.meta.dirname, "../cli.js")) {
    this.databasePath = resolve(databasePath);
    this.cliPath = resolve(cliPath);
  }

  private async run(args: string[]): Promise<string> {
    try {
      const result = await execFileAsync(process.execPath, [this.cliPath, ...args], {
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return result.stdout;
    } catch (error) {
      const failure = error as CliError;
      const parsed = diagnostic(failure.stderr);
      if (parsed) throw new TutorAdapterError(parsed.code, parsed.message, parsed.code === "PERSISTENCE_FAILURE");
      throw new TutorAdapterError(
        "CLI_UNCERTAIN",
        "The trusted CLI process ended without an authoritative receipt or rejection.",
        true,
      );
    }
  }

  public async loadContext(): Promise<TutorContext> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const directory = await mkdtemp(join(tmpdir(), "amanuensis-tutor-context-"));
      const exportPath = join(directory, "export.json");
      try {
        await this.run([
          "export",
          "--db", this.databasePath,
          "--out", exportPath,
          "--format-version", "2",
        ]);
        const exported = historyExportSchema.parse(JSON.parse(await readFile(exportPath, "utf8")));
        const active = exported.active.frame;
        const occurrence = active === null
          ? undefined
          : exported.captureLedger.occurrences.find((item) => item.frameId === active.id);
        if (occurrence === undefined) return buildTutorContext(exported);

        const output = await this.run([
          "history-context",
          "--db", this.databasePath,
          "--occurrence-id", occurrence.occurrenceId,
        ]);
        const historyContext = historyContextSchema.parse(JSON.parse(output));
        if (historyContext.checkpointRevision !== exported.checkpoint.revision) continue;
        return buildTutorContext(exported, historyContext);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
    throw new TutorAdapterError(
      "CONTEXT_REVISION_CHANGED",
      "Authoritative state changed repeatedly while tutor context was being constructed.",
      true,
    );
  }

  public async apply(command: AnyTutorCommand, options: ApplyOptions = {}): Promise<Receipt> {
    const directory = await mkdtemp(join(tmpdir(), "amanuensis-tutor-command-"));
    const commandPath = join(directory, "command.json");
    try {
      await writeFile(commandPath, `${JSON.stringify(command, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      const args = ["apply", "--db", this.databasePath, "--command", commandPath];
      if (options.crashPoint !== undefined) args.push("--crash", options.crashPoint);
      return receiptSchema.parse(JSON.parse(await this.run(args)));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
