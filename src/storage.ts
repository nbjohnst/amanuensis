import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AmanuensisError, invariant } from "./errors.js";
import {
  CHECKPOINT_VERSION,
  EVENT_VERSION,
  checkpointSchema,
  commandSchema,
  eventSchema,
  receiptSchema,
  type Checkpoint,
  type Command,
  type Event,
  type Receipt,
} from "./schema.js";
import { applyAction, replayEvents } from "./state.js";

export const SQL_SCHEMA_VERSION = 2 as const;

type Db = Database.Database;

export type CrashPoint = "before-commit" | "after-commit";

export interface ExecuteOptions {
  now?: () => string;
  crashPoint?: CrashPoint;
  hardExit?: boolean;
}

const migrationDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../migrations");

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function requestHash(command: Command): string {
  return createHash("sha256").update(canonicalJson(command)).digest("hex");
}

function migrationVersion(filename: string): number {
  const match = /^(\d+)_.*\.sql$/.exec(filename);
  invariant(match?.[1], "INVALID_MIGRATION_NAME", `Invalid migration filename: ${filename}`);
  return Number(match[1]);
}

export function migrate(db: Db, now: () => string = () => new Date().toISOString()): void {
  const files = readdirSync(migrationDirectory)
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();

  for (const filename of files) {
    const version = migrationVersion(filename);
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
    const alreadyApplied = hasTable
      ? db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version)
      : undefined;
    if (alreadyApplied) continue;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(readFileSync(resolve(migrationDirectory, filename), "utf8"));
      db.prepare("INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)")
        .run(version, filename, now());
      db.exec("COMMIT");
    } catch (error) {
      if (db.inTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  const current = schemaVersion(db);
  invariant(current === SQL_SCHEMA_VERSION, "SCHEMA_VERSION_MISMATCH", `Expected SQL schema ${SQL_SCHEMA_VERSION}, found ${current}.`);
}

export function openDatabase(path: string, options: { readonly?: boolean; migrate?: boolean } = {}): Db {
  const db = new Database(path, {
    readonly: options.readonly ?? false,
    fileMustExist: options.readonly ?? false,
  });
  try {
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");
    if (!(options.readonly ?? false)) db.pragma("journal_mode = WAL");
    if (options.migrate ?? !(options.readonly ?? false)) {
      migrate(db);
    } else {
      const current = schemaVersion(db);
      invariant(
        current === SQL_SCHEMA_VERSION,
        "SCHEMA_VERSION_MISMATCH",
        `Expected SQL schema ${SQL_SCHEMA_VERSION}, found ${current}.`,
      );
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function schemaVersion(db: Db): number {
  const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null };
  return row.version ?? 0;
}

export function readCheckpoint(db: Db): Checkpoint {
  const row = db.prepare("SELECT state_json FROM checkpoint WHERE singleton = 1").get() as { state_json: string } | undefined;
  invariant(row, "CHECKPOINT_MISSING", "The checkpoint row is missing.");
  let raw: unknown;
  try {
    raw = JSON.parse(row.state_json);
  } catch {
    throw new AmanuensisError("CORRUPT_CHECKPOINT", "The checkpoint contains invalid JSON.");
  }
  const version = (raw as { checkpointVersion?: unknown } | null)?.checkpointVersion;
  if (version !== CHECKPOINT_VERSION) {
    throw new AmanuensisError(
      "UNSUPPORTED_CHECKPOINT_VERSION",
      `Cannot read checkpoint version ${String(version)}.`,
    );
  }
  const result = checkpointSchema.safeParse(raw);
  if (!result.success) {
    throw new AmanuensisError("CORRUPT_CHECKPOINT", `The checkpoint is malformed: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function readEvents(db: Db): Event[] {
  const rows = db.prepare(`
    SELECT sequence, event_id, command_id, revision, event_version, event_type, occurred_at, payload_json
    FROM events
    ORDER BY sequence
  `).all() as Array<{
    sequence: number;
    event_id: string;
    command_id: string;
    revision: number;
    event_version: number;
    event_type: string;
    occurred_at: string;
    payload_json: string;
  }>;
  return rows.map((row) => {
    let raw: unknown;
    try {
      raw = JSON.parse(row.payload_json);
    } catch {
      throw new AmanuensisError("CORRUPT_EVENT_RECORD", `Event sequence ${row.sequence} contains invalid JSON.`);
    }

    const payloadVersion = (raw as { eventVersion?: unknown } | null)?.eventVersion;
    if (row.event_version !== EVENT_VERSION || payloadVersion !== EVENT_VERSION) {
      const version = payloadVersion !== EVENT_VERSION ? payloadVersion : row.event_version;
      throw new AmanuensisError("UNKNOWN_EVENT_VERSION", `Cannot read event version ${String(version)}.`);
    }

    const result = eventSchema.safeParse(raw);
    if (!result.success) {
      throw new AmanuensisError(
        "CORRUPT_EVENT_RECORD",
        `Event sequence ${row.sequence} is incomplete or malformed: ${z.prettifyError(result.error)}`,
      );
    }

    const event = result.data;
    const columnsMatch = event.eventId === row.event_id
      && event.commandId === row.command_id
      && event.revision === row.revision
      && event.eventVersion === row.event_version
      && event.action.type === row.event_type
      && event.occurredAt === row.occurred_at;
    invariant(
      columnsMatch,
      "EVENT_RECORD_MISMATCH",
      `Event sequence ${row.sequence} does not match its indexed columns.`,
    );
    return event;
  });
}

function crash(options: ExecuteOptions, point: CrashPoint): void {
  if (options.crashPoint !== point) return;
  if (options.hardExit) process.exit(point === "before-commit" ? 70 : 71);
  throw new AmanuensisError("SIMULATED_CRASH", `Simulated process death ${point}.`);
}

export function executeCommand(db: Db, external: unknown, options: ExecuteOptions = {}): Receipt {
  const proposedAction = (external as { action?: { type?: unknown; learnerAuthorized?: unknown } } | null)?.action;
  if (proposedAction?.type === "resolve" && proposedAction.learnerAuthorized !== true) {
    throw new AmanuensisError(
      "LEARNER_AUTHORIZATION_REQUIRED",
      "Resolving a seam requires explicit learnerAuthorized: true.",
    );
  }
  const command = commandSchema.parse(external);
  const hash = requestHash(command);
  const now = options.now ?? (() => new Date().toISOString());
  let committed = false;

  db.exec("BEGIN IMMEDIATE");
  try {
    // Idempotency intentionally precedes optimistic revision checking.
    const prior = db.prepare("SELECT request_hash, receipt_json FROM command_receipts WHERE command_id = ?")
      .get(command.commandId) as { request_hash: string; receipt_json: string } | undefined;
    if (prior) {
      invariant(prior.request_hash === hash, "COMMAND_ID_REUSED", `Command ID ${command.commandId} was already used with different content.`);
      const receipt = receiptSchema.parse(JSON.parse(prior.receipt_json));
      db.exec("COMMIT");
      committed = true;
      return receipt;
    }

    const state = readCheckpoint(db);
    invariant(command.expectedRevision === state.revision, "STALE_REVISION", `Expected revision ${command.expectedRevision}, but current revision is ${state.revision}.`);

    const occurredAt = now();
    const next = applyAction(state, command.action, occurredAt);
    const event: Event = eventSchema.parse({
      eventVersion: EVENT_VERSION,
      eventId: `event:${command.commandId}`,
      commandId: command.commandId,
      revision: next.revision,
      occurredAt,
      action: command.action,
    });
    const receipt: Receipt = receiptSchema.parse({
      receiptVersion: 1,
      commandId: command.commandId,
      eventId: event.eventId,
      revision: next.revision,
      committedAt: occurredAt,
    });

    db.prepare(`
      INSERT INTO events(event_id, command_id, revision, event_version, event_type, occurred_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(event.eventId, event.commandId, event.revision, event.eventVersion, event.action.type, event.occurredAt, JSON.stringify(event));
    db.prepare(`
      UPDATE checkpoint
      SET checkpoint_version = ?, revision = ?, state_json = ?, updated_at = ?
      WHERE singleton = 1
    `).run(CHECKPOINT_VERSION, next.revision, JSON.stringify(next), occurredAt);
    db.prepare(`
      INSERT INTO command_receipts(command_id, request_hash, revision, receipt_json, committed_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(command.commandId, hash, receipt.revision, JSON.stringify(receipt), receipt.committedAt);

    crash(options, "before-commit");
    db.exec("COMMIT");
    committed = true;
    crash(options, "after-commit");
    return receipt;
  } catch (error) {
    if (!committed && db.inTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function rebuildCheckpoint(db: Db): Checkpoint {
  const events = readEvents(db);
  const rebuilt = replayEvents(events);
  const lastEvent = events.at(-1);
  const updatedAt = lastEvent?.occurredAt ?? "1970-01-01T00:00:00.000Z";
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`
      UPDATE checkpoint
      SET checkpoint_version = ?, revision = ?, state_json = ?, updated_at = ?
      WHERE singleton = 1
    `).run(CHECKPOINT_VERSION, rebuilt.revision, JSON.stringify(rebuilt), updatedAt);
    db.exec("COMMIT");
  } catch (error) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return rebuilt;
}
