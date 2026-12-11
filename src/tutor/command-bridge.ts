import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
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
const executionLockSchema = z.object({
  lockVersion: z.literal(1),
  token: z.uuid(),
  pid: z.int().positive(),
  commandId: z.string().min(1),
}).strict();
type ExecutionLock = z.infer<typeof executionLockSchema>;
export type AnyTutorCommand = Command | CommandV2;

export interface ApplyOptions {
  crashPoint?: "before-commit" | "after-commit" | "during-lock-reclamation";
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
  private readonly executionLockPath: string;
  private readonly reaperLockPath: string;

  public constructor(databasePath: string, cliPath = resolve(import.meta.dirname, "../cli.js")) {
    this.databasePath = resolve(databasePath);
    this.cliPath = resolve(cliPath);
    this.pendingPath = `${this.databasePath}.tutor-pending.json`;
    this.executionLockPath = `${this.databasePath}.tutor-executor.lock`;
    this.reaperLockPath = `${this.executionLockPath}.reaper`;
  }

  private async readExecutionLock(): Promise<ExecutionLock | null> {
    return this.readLockFile(
      this.executionLockPath,
      "CORRUPT_EXECUTION_LOCK",
      "execution",
    );
  }

  private async readReaperLock(): Promise<ExecutionLock | null> {
    return this.readLockFile(
      this.reaperLockPath,
      "CORRUPT_REAPER_LOCK",
      "reaper",
    );
  }

  private async readLockFile(
    path: string,
    diagnosticCode: string,
    label: string,
  ): Promise<ExecutionLock | null> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new TutorAdapterError(diagnosticCode, `The tutor ${label} lock is not valid JSON.`);
    }
    const parsed = executionLockSchema.safeParse(raw);
    if (!parsed.success) {
      throw new TutorAdapterError(diagnosticCode, `The tutor ${label} lock is malformed or unsupported.`);
    }
    return parsed.data;
  }

  private processIsAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  }

  private async removeAbandonedReaper(): Promise<void> {
    const abandoned = await this.readReaperLock();
    if (abandoned === null) return;
    if (this.processIsAlive(abandoned.pid)) {
      throw new TutorAdapterError(
        "COMMAND_IN_PROGRESS",
        "Another tutor process is recovering an abandoned execution lock.",
        true,
      );
    }

    const current = await this.readReaperLock();
    if (current === null || current.token !== abandoned.token) return;
    await rm(this.reaperLockPath, { force: true });
    await rm(`${this.executionLockPath}.tmp-${abandoned.token}`, { force: true });
  }

  private async acquireExecutionLock(
    commandId: string,
    crashPoint: ApplyOptions["crashPoint"],
  ): Promise<() => Promise<void>> {
    const owner = executionLockSchema.parse({
      lockVersion: 1,
      token: randomUUID(),
      pid: process.pid,
      commandId,
    });
    const temporaryPath = `${this.executionLockPath}.tmp-${owner.token}`;
    try {
      const handle = await open(temporaryPath, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(owner)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }

      for (;;) {
        try {
          await link(temporaryPath, this.executionLockPath);
          return async () => {
            const current = await this.readExecutionLock();
            if (current === null) return;
            if (current.token !== owner.token) {
              throw new TutorAdapterError(
                "EXECUTION_LOCK_OWNERSHIP_LOST",
                "The tutor executor cannot release a lock owned by another process.",
              );
            }
            await rm(this.executionLockPath, { force: true });
          };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const existing = await this.readExecutionLock();
          if (existing === null) continue;
          if (this.processIsAlive(existing.pid)) {
            throw new TutorAdapterError(
              "COMMAND_IN_PROGRESS",
              `Tutor command ${existing.commandId} is already executing; retry after it finishes.`,
              true,
            );
          }

          try {
            await link(temporaryPath, this.reaperLockPath);
          } catch (reaperError) {
            if ((reaperError as NodeJS.ErrnoException).code === "EEXIST") {
              await this.removeAbandonedReaper();
              continue;
            }
            throw reaperError;
          }
          try {
            if (crashPoint === "during-lock-reclamation") process.exit(86);
            const current = await this.readExecutionLock();
            if (current?.token === existing.token && !this.processIsAlive(current.pid)) {
              await rm(this.executionLockPath, { force: true });
            }
          } finally {
            await rm(this.reaperLockPath, { force: true });
          }
        }
      }
    } finally {
      await rm(temporaryPath, { force: true });
    }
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
    const releaseExecutionLock = await this.acquireExecutionLock(command.commandId, options.crashPoint);
    try {
      await this.preservePendingCommand(command);
      const directory = await mkdtemp(join(tmpdir(), "amanuensis-tutor-command-"));
      const commandPath = join(directory, "command.json");
      try {
        await writeFile(commandPath, `${JSON.stringify(command, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        const args = ["apply", "--db", this.databasePath, "--command", commandPath];
        if (options.crashPoint === "before-commit" || options.crashPoint === "after-commit") {
          args.push("--crash", options.crashPoint);
        }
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
    } finally {
      await releaseExecutionLock();
    }
  }
}
