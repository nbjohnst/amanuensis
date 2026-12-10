import type Database from "better-sqlite3";
import {
  CHECKPOINT_VERSION,
  EVENT_VERSION,
  EXPORT_VERSION,
  exportSchema,
  type AmanuensisExport,
} from "./schema.js";
import {
  CAPTURE_LEDGER_VERSION,
  EXPORT_VERSION_V2,
  historyExportSchema,
  type HistoryExport,
} from "./history-schema.js";
import { replayLedger } from "./history.js";
import { activeFrame, ancestorsFor } from "./state.js";
import { readCheckpoint, readEvents, schemaVersion } from "./storage.js";

export function createExport(
  db: Database.Database,
  now: () => string = () => new Date().toISOString(),
): AmanuensisExport {
  const checkpoint = readCheckpoint(db);
  const frame = activeFrame(checkpoint);
  const ancestors = ancestorsFor(checkpoint);
  return exportSchema.parse({
    exportVersion: EXPORT_VERSION,
    // Export v1 is a frozen compatibility projection for the published schema-2 contract.
    sqlSchemaVersion: 2,
    eventFormatVersion: EVENT_VERSION,
    checkpointVersion: CHECKPOINT_VERSION,
    exportedAt: now(),
    checkpoint,
    active: {
      frame,
      ancestors,
      returnPath: [...ancestors].reverse().map((ancestor) => ancestor.id),
    },
  });
}

export function createHistoryExport(
  db: Database.Database,
  now: () => string = () => new Date().toISOString(),
): HistoryExport {
  const checkpoint = readCheckpoint(db);
  const frame = activeFrame(checkpoint);
  const ancestors = ancestorsFor(checkpoint);
  const captureLedger = replayLedger(readEvents(db)).captureLedger;
  return historyExportSchema.parse({
    exportVersion: EXPORT_VERSION_V2,
    sqlSchemaVersion: schemaVersion(db),
    eventFormatVersions: [1, 2],
    checkpointVersion: CHECKPOINT_VERSION,
    captureLedgerVersion: CAPTURE_LEDGER_VERSION,
    exportedAt: now(),
    checkpoint,
    active: {
      frame,
      ancestors,
      returnPath: [...ancestors].reverse().map((ancestor) => ancestor.id),
    },
    captureLedger,
  });
}
