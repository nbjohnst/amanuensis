import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AmanuensisError, invariant } from "./errors.js";
import {
  commandV2Schema,
  eventV2Schema,
  type CaptureLedger,
  type CommandV2,
  type EventV2,
} from "./history-schema.js";
import { applyEventV2Operation, replayLedger, type AnyEvent } from "./history.js";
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
import { applyAction } from "./state.js";

export const SQL_SCHEMA_VERSION = 3 as const;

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

type AnyCommand = Command | CommandV2;

function requestHash(command: AnyCommand): string {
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

export function readEvents(db: Db): AnyEvent[] {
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
    const supported = (value: unknown): value is 1 | 2 => value === 1 || value === 2;
    if (!supported(row.event_version) || !supported(payloadVersion)) {
      const version = !supported(payloadVersion) ? payloadVersion : row.event_version;
      throw new AmanuensisError("UNKNOWN_EVENT_VERSION", `Cannot read event version ${String(version)}.`);
    }
    invariant(
      row.event_version === payloadVersion,
      "EVENT_RECORD_MISMATCH",
      `Event sequence ${row.sequence} version does not match its indexed column.`,
    );

    const result = payloadVersion === EVENT_VERSION
      ? eventSchema.safeParse(raw)
      : eventV2Schema.safeParse(raw);
    if (!result.success) {
      throw new AmanuensisError(
        "CORRUPT_EVENT_RECORD",
        `Event sequence ${row.sequence} is incomplete or malformed: ${z.prettifyError(result.error)}`,
      );
    }

    const event = result.data as AnyEvent;
    const eventType = event.eventVersion === 1 ? event.action.type : event.operation.type;
    const columnsMatch = event.eventId === row.event_id
      && event.commandId === row.command_id
      && event.revision === row.revision
      && event.eventVersion === row.event_version
      && eventType === row.event_type
      && event.occurredAt === row.occurred_at;
    invariant(
      columnsMatch,
      "EVENT_RECORD_MISMATCH",
      `Event sequence ${row.sequence} does not match its indexed columns.`,
    );
    return event;
  });
}

export function readCaptureLedger(db: Db): CaptureLedger {
  return replayLedger(readEvents(db)).captureLedger;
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
  const commandVersion = (external as { commandVersion?: unknown } | null)?.commandVersion;
  const command: AnyCommand = commandVersion === 1
    ? commandSchema.parse(external)
    : commandVersion === 2
      ? commandV2Schema.parse(external)
      : (() => {
        throw new AmanuensisError("UNKNOWN_COMMAND_VERSION", `Cannot execute command version ${String(commandVersion)}.`);
      })();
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
    const capability = db.prepare("SELECT enabled FROM engine_capabilities WHERE capability = 'seam_history_v1'")
      .get() as { enabled: number } | undefined;
    invariant(capability, "SCHEMA_CAPABILITY_MISSING", "The seam-history capability record is missing.");
    const historyActive = capability.enabled === 1;
    let next: Checkpoint;
    let event: AnyEvent;

    if (command.commandVersion === 1 && !historyActive) {
      next = applyAction(state, command.action, occurredAt);
      event = eventSchema.parse({
        eventVersion: EVENT_VERSION,
        eventId: `event:${command.commandId}`,
        commandId: command.commandId,
        revision: next.revision,
        occurredAt,
        action: command.action,
      });
    } else {
      if (command.commandVersion === 1) {
        invariant(
          command.action.type !== "hold" && command.action.type !== "descend",
          "OCCURRENCE_METADATA_REQUIRED",
          "An H1 ledger requires command version 2 occurrence metadata for hold and descend.",
        );
      }
      const captureLedger = replayLedger(readEvents(db)).captureLedger;
      const operation = command.commandVersion === 2
        ? command.action
        : { type: "legacy-action" as const, action: command.action };
      const applied = applyEventV2Operation(state, captureLedger, operation, {
        eventId: `event:${command.commandId}`,
        revision: state.revision + 1,
        occurredAt,
      });
      next = applied.checkpoint;
      event = eventV2Schema.parse({
        eventVersion: 2,
        eventId: `event:${command.commandId}`,
        commandId: command.commandId,
        revision: next.revision,
        occurredAt,
        operation,
      });
      if (!historyActive) {
        db.prepare("UPDATE engine_capabilities SET enabled = 1 WHERE capability = 'seam_history_v1'").run();
      }
    }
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
    `).run(
      event.eventId,
      event.commandId,
      event.revision,
      event.eventVersion,
      event.eventVersion === 1 ? event.action.type : event.operation.type,
      event.occurredAt,
      JSON.stringify(event),
    );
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
  const rebuilt = replayLedger(events).checkpoint;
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
