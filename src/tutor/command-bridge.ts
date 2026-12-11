import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  commandV2Schema,
  historyContextSchema,
  historyExportSchema,
  type CommandV2,
} from "../history-schema.js";
import { commandSchema, receiptSchema, type Command, type Receipt } from "../schema.js";
import { buildTutorContext, type TutorContext } from "./context.js";
import { TutorAdapterError } from "./errors.js";

const execFileAsync = promisify(execFile);
export type AnyTutorCommand = Command | CommandV2;

export interface ApplyOptions {
  crashPoint?: "before-commit" | "after-commit";
}

export interface TutorCommandBridge {
  loadContext(): Promise<TutorContext>;
  loadPendingCommand(): Promise<AnyTutorCommand | null>;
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
  private readonly pendingPath: string;

  public constructor(databasePath: string, cliPath = resolve(import.meta.dirname, "../cli.js")) {
    this.databasePath = resolve(databasePath);
    this.cliPath = resolve(cliPath);
    this.pendingPath = `${this.databasePath}.tutor-pending.json`;
  }

  public async loadPendingCommand(): Promise<AnyTutorCommand | null> {
    let text: string;
    try {
      text = await readFile(this.pendingPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new TutorAdapterError("CORRUPT_PENDING_COMMAND", "The pending tutor command is not valid JSON.");
    }
    const version = (raw as { commandVersion?: unknown } | null)?.commandVersion;
    const parsed = version === 1 ? commandSchema.safeParse(raw) : commandV2Schema.safeParse(raw);
    if (!parsed.success) {
      throw new TutorAdapterError("CORRUPT_PENDING_COMMAND", "The pending tutor command is malformed or unsupported.");
    }
    return parsed.data;
  }

  private async preservePendingCommand(command: AnyTutorCommand): Promise<void> {
    const normalized = command.commandVersion === 1
      ? commandSchema.parse(command)
      : commandV2Schema.parse(command);
    const temporaryPath = `${this.pendingPath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      const handle = await open(temporaryPath, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      for (;;) {
        try {
          // The hard link is an atomic no-clobber publish on the database filesystem.
          await link(temporaryPath, this.pendingPath);
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const existing = await this.loadPendingCommand();
          if (existing === null) continue;
          if (JSON.stringify(existing) !== JSON.stringify(normalized)) {
            throw new TutorAdapterError(
              "PENDING_COMMAND_EXISTS",
              "A different uncertain tutor command must be recovered before another command is submitted.",
            );
          }
          return;
        }
      }
    } finally {
      await rm(temporaryPath, { force: true });
    }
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
    await this.preservePendingCommand(command);
    const directory = await mkdtemp(join(tmpdir(), "amanuensis-tutor-command-"));
    const commandPath = join(directory, "command.json");
    try {
      await writeFile(commandPath, `${JSON.stringify(command, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      const args = ["apply", "--db", this.databasePath, "--command", commandPath];
      if (options.crashPoint !== undefined) args.push("--crash", options.crashPoint);
      try {
        const receipt = receiptSchema.parse(JSON.parse(await this.run(args)));
        await rm(this.pendingPath, { force: true });
        return receipt;
      } catch (error) {
        if (!(error instanceof TutorAdapterError && error.code === "CLI_UNCERTAIN")) {
          await rm(this.pendingPath, { force: true });
        }
        throw error;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
