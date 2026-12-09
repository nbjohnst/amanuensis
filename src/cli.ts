#!/usr/bin/env node
import Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { AmanuensisError } from "./errors.js";
import { createExport } from "./export.js";
import { activeFrame, ancestorsFor } from "./state.js";
import {
  executeCommand,
  openDatabase,
  readCheckpoint,
  rebuildCheckpoint,
  type CrashPoint,
} from "./storage.js";

function option(args: string[], name: string, required = true): string | undefined {
  const index = args.indexOf(name);
  const value = index >= 0 ? args[index + 1] : undefined;
  if (required && (!value || value.startsWith("--"))) throw new AmanuensisError("MISSING_OPTION", `Missing ${name}.`);
  return value;
}

function usage(): never {
  throw new AmanuensisError("USAGE", [
    "Usage:",
    "  amanuensis init --db <path>",
    "  amanuensis apply --db <path> --command <json> [--crash before-commit|after-commit]",
    "  amanuensis show --db <path>",
    "  amanuensis export --db <path> --out <json>",
    "  amanuensis replay-copy --db <path> --copy <path> --out <json>",
  ].join("\n"));
}

function summary(dbPath: string): object {
  const db = openDatabase(dbPath, { readonly: true, migrate: false });
  try {
    const state = readCheckpoint(db);
    const active = activeFrame(state);
    const ancestors = ancestorsFor(state);
    return {
      revision: state.revision,
      activeFrameId: active?.id ?? null,
      activePrompt: active?.prompt ?? null,
      ancestors: ancestors.map((frame) => ({ id: frame.id, prompt: frame.prompt })),
      returnPath: [...ancestors].reverse().map((frame) => frame.id),
      pause: state.pause === null ? null : {
        paused: true,
        modality: state.pause.modality,
        nextAction: state.pause.nextAction,
      },
      nextAction: state.pause?.nextAction ?? active?.nextAction ?? null,
    };
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  const [, , subcommand, ...args] = process.argv;
  if (!subcommand) usage();

  if (subcommand === "init") {
    const dbPath = resolve(option(args, "--db")!);
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = openDatabase(dbPath);
    const state = readCheckpoint(db);
    db.close();
    process.stdout.write(`${JSON.stringify({ database: dbPath, revision: state.revision })}\n`);
    return;
  }

  if (subcommand === "apply") {
    const dbPath = resolve(option(args, "--db")!);
    const commandPath = resolve(option(args, "--command")!);
    const crashValue = option(args, "--crash", false);
    const crashPoint = crashValue === undefined
      ? undefined
      : z.enum(["before-commit", "after-commit"]).parse(crashValue) as CrashPoint;
    let command: unknown;
    try {
      command = JSON.parse(readFileSync(commandPath, "utf8"));
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new AmanuensisError("INVALID_EXTERNAL_JSON", "The command file does not contain valid JSON.");
      }
      throw error;
    }
    const db = openDatabase(dbPath);
    try {
      const receipt = executeCommand(db, command, {
        ...(crashPoint === undefined ? {} : { crashPoint, hardExit: true }),
      });
      process.stdout.write(`${JSON.stringify(receipt)}\n`);
    } finally {
      db.close();
    }
    return;
  }

  if (subcommand === "show") {
    const dbPath = resolve(option(args, "--db")!);
    process.stdout.write(`${JSON.stringify(summary(dbPath), null, 2)}\n`);
    return;
  }

  if (subcommand === "export") {
    const dbPath = resolve(option(args, "--db")!);
    const outputPath = resolve(option(args, "--out")!);
    const db = openDatabase(dbPath, { readonly: true, migrate: false });
    try {
      const exported = createExport(db);
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
      process.stdout.write(`${JSON.stringify({ output: outputPath, revision: exported.checkpoint.revision })}\n`);
    } finally {
      db.close();
    }
    return;
  }

  if (subcommand === "replay-copy") {
    const dbPath = resolve(option(args, "--db")!);
    const copyPath = resolve(option(args, "--copy")!);
    const outputPath = resolve(option(args, "--out")!);
    if (existsSync(copyPath)) throw new AmanuensisError("COPY_EXISTS", `Refusing to overwrite ${copyPath}.`);
    mkdirSync(dirname(copyPath), { recursive: true });
    const source = openDatabase(dbPath, { readonly: true, migrate: false });
    await source.backup(copyPath);
    source.close();
    const copy = openDatabase(copyPath);
    try {
      const rebuilt = rebuildCheckpoint(copy);
      const exported = createExport(copy);
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
      process.stdout.write(`${JSON.stringify({ copy: copyPath, output: outputPath, revision: rebuilt.revision })}\n`);
    } finally {
      copy.close();
    }
    return;
  }

  usage();
}

main().catch((error: unknown) => {
  const payload = error instanceof AmanuensisError
    ? { code: error.code, message: error.message }
    : error instanceof z.ZodError
      ? { code: "INVALID_EXTERNAL_JSON", message: z.prettifyError(error) }
      : error instanceof Database.SqliteError
        ? { code: "PERSISTENCE_FAILURE", message: error.message }
      : { code: "UNEXPECTED", message: error instanceof Error ? error.message : String(error) };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
  process.exitCode = 1;
});
