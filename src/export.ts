import type Database from "better-sqlite3";
import {
  CHECKPOINT_VERSION,
  EVENT_VERSION,
  EXPORT_VERSION,
  exportSchema,
  type AmanuensisExport,
} from "./schema.js";
import { activeFrame, ancestorsFor } from "./state.js";
import { readCheckpoint, schemaVersion } from "./storage.js";

export function createExport(
  db: Database.Database,
  now: () => string = () => new Date().toISOString(),
): AmanuensisExport {
  const checkpoint = readCheckpoint(db);
  const frame = activeFrame(checkpoint);
  const ancestors = ancestorsFor(checkpoint);
  return exportSchema.parse({
    exportVersion: EXPORT_VERSION,
    sqlSchemaVersion: schemaVersion(db),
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
