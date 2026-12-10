import { invariant } from "./errors.js";
import {
  HISTORY_CONTEXT_VERSION,
  HISTORY_REPORT_VERSION,
  historyContextSchema,
  historyReportSchema,
  occurrenceHistorySchema,
  type CaptureLedger,
  type HistoryContext,
  type HistoryReport,
  type OccurrenceHistory,
  type SeamOccurrence,
} from "./history-schema.js";
import type { Checkpoint, Frame } from "./schema.js";

function occurrenceHistory(
  checkpoint: Checkpoint,
  ledger: CaptureLedger,
  occurrence: SeamOccurrence,
): OccurrenceHistory {
  const entries = ledger.entries
    .filter((entry) => entry.occurrenceId === occurrence.occurrenceId)
    .sort((left, right) => left.eventRevision - right.eventRevision);
  const evidence = checkpoint.evidence.filter((item) => item.frameId === occurrence.frameId);
  return occurrenceHistorySchema.parse({
    occurrence,
    entries,
    evidence,
    uncertainties: entries.filter((entry) => entry.contentType === "uncertainty"),
    resolutionRecorded: checkpoint.resolutions.some((resolution) => resolution.frameId === occurrence.frameId),
  });
}

export function createHistoryReport(
  checkpoint: Checkpoint,
  ledger: CaptureLedger,
  filter: { conceptId?: string; occurrenceId?: string } = {},
): HistoryReport {
  let occurrences = ledger.occurrences;
  if (filter.conceptId !== undefined) {
    occurrences = occurrences.filter((occurrence) => occurrence.conceptId === filter.conceptId);
  }
  if (filter.occurrenceId !== undefined) {
    occurrences = occurrences.filter((occurrence) => occurrence.occurrenceId === filter.occurrenceId);
  }
  return historyReportSchema.parse({
    historyReportVersion: HISTORY_REPORT_VERSION,
    checkpointRevision: checkpoint.revision,
    filter: {
      conceptId: filter.conceptId ?? null,
      occurrenceId: filter.occurrenceId ?? null,
    },
    occurrenceFrequency: occurrences.length,
    occurrences: occurrences.map((occurrence) => occurrenceHistory(checkpoint, ledger, occurrence)),
  });
}

function ancestorsForFrame(checkpoint: Checkpoint, frameId: string): Frame[] {
  const byId = new Map(checkpoint.frames.map((frame) => [frame.id, frame]));
  const result: Frame[] = [];
  let current = byId.get(frameId);
  invariant(current, "FRAME_NOT_FOUND", `Frame ${frameId} does not exist.`);
  while (current.parentId !== null) {
    const parent = byId.get(current.parentId);
    invariant(parent, "CORRUPT_STATE", `Parent frame ${current.parentId} does not exist.`);
    result.unshift(parent);
    current = parent;
  }
  return result;
}

export function createHistoryContext(
  checkpoint: Checkpoint,
  ledger: CaptureLedger,
  occurrenceId: string,
  includeRelatedConcept = false,
): HistoryContext {
  const occurrence = ledger.occurrences.find((item) => item.occurrenceId === occurrenceId);
  invariant(occurrence, "OCCURRENCE_NOT_FOUND", `Occurrence ${occurrenceId} does not exist.`);
  const related = includeRelatedConcept && occurrence.conceptId !== null
    ? ledger.occurrences.filter((item) => item.conceptId === occurrence.conceptId && item.occurrenceId !== occurrenceId)
    : [];
  return historyContextSchema.parse({
    historyContextVersion: HISTORY_CONTEXT_VERSION,
    checkpointRevision: checkpoint.revision,
    current: occurrenceHistory(checkpoint, ledger, occurrence),
    ancestorFrames: ancestorsForFrame(checkpoint, occurrence.frameId),
    relatedConceptOccurrences: related.map((item) => occurrenceHistory(checkpoint, ledger, item)),
  });
}
