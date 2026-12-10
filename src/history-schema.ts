import { z } from "zod";
import {
  actionSchema,
  checkpointSchema,
  evidenceInputSchema,
  evidenceSchema,
  frameInputSchema,
  frameSchema,
} from "./schema.js";

export const COMMAND_VERSION_V2 = 2 as const;
export const EVENT_VERSION_V2 = 2 as const;
export const CAPTURE_LEDGER_VERSION = 1 as const;
export const EXPORT_VERSION_V2 = 2 as const;
export const PROVENANCE_VERSION = 1 as const;
export const HISTORY_REPORT_VERSION = 1 as const;
export const HISTORY_CONTEXT_VERSION = 1 as const;

const id = z.string().min(1).max(200);
const eventId = z.string().min(1).max(220);
const nonEmpty = z.string().min(1);

export const provenanceSchema = z.object({
  provenanceVersion: z.literal(PROVENANCE_VERSION),
  basis: z.enum(["observed", "generated", "inferred"]),
  sourceType: z.enum(["learner", "human-tutor", "tutor-model", "trusted-host"]),
  sourceId: id.nullable(),
}).strict();

export const instructionalOutcomeSchema = z.enum([
  "recognition",
  "prompted-correctness",
  "independent-application",
  "independent-explanation",
  "reconstruction",
  "delayed-retention",
]);

export const seamOccurrenceInputSchema = z.object({
  occurrenceId: id,
  conceptId: id.nullable(),
  frameId: id,
  sessionId: id.nullable(),
  parentOccurrenceId: id.nullable(),
  concept: nonEmpty.nullable(),
  parentObjective: nonEmpty,
  exactFracture: nonEmpty,
  statedDifficulty: nonEmpty.nullable(),
  abstractionLevel: nonEmpty,
  provenance: provenanceSchema,
}).strict();

export const seamOccurrenceSchema = seamOccurrenceInputSchema.extend({
  status: z.enum(["held", "paused", "returned", "resolved"]),
  eventId,
  eventRevision: z.number().int().positive(),
  recordedAt: z.iso.datetime(),
}).strict();

export const microLoopEntryInputSchema = z.object({
  entryId: id,
  occurrenceId: id,
  loopId: id,
  parentLoopId: id.nullable(),
  attemptId: id.nullable(),
  phase: z.enum(["identify", "decompose", "buttress", "verify", "reintegrate"]),
  contentType: z.enum([
    "explanation",
    "analogy",
    "exercise",
    "learner-response",
    "assessment",
    "uncertainty",
    "other",
  ]),
  exactContent: nonEmpty,
  evidenceId: id.nullable(),
  outcomes: z.array(instructionalOutcomeSchema).refine(
    (items) => new Set(items).size === items.length,
    "Instructional outcomes must be unique.",
  ),
  provenance: provenanceSchema,
}).strict();

export const microLoopEntrySchema = microLoopEntryInputSchema.extend({
  eventId,
  eventRevision: z.number().int().positive(),
  recordedAt: z.iso.datetime(),
}).strict();

const occurrenceNavigationSchemas = [
  z.object({
    type: z.literal("hold-occurrence"),
    frame: frameInputSchema,
    occurrence: seamOccurrenceInputSchema,
  }).strict(),
  z.object({
    type: z.literal("descend-occurrence"),
    frame: frameInputSchema,
    occurrence: seamOccurrenceInputSchema,
  }).strict(),
] as const;

export const historyActionSchema = z.discriminatedUnion("type", [
  ...occurrenceNavigationSchemas,
  z.object({
    type: z.literal("record-micro-loop-entry"),
    entry: microLoopEntryInputSchema,
  }).strict(),
  z.object({
    type: z.literal("record-evidence-and-micro-loop-entry"),
    evidence: evidenceInputSchema,
    entry: microLoopEntryInputSchema,
  }).strict(),
]);

export const commandV2Schema = z.object({
  commandVersion: z.literal(COMMAND_VERSION_V2),
  commandId: id,
  expectedRevision: z.number().int().nonnegative(),
  action: historyActionSchema,
}).strict();

export const eventV2OperationSchema = z.discriminatedUnion("type", [
  ...occurrenceNavigationSchemas,
  z.object({
    type: z.literal("record-micro-loop-entry"),
    entry: microLoopEntryInputSchema,
  }).strict(),
  z.object({
    type: z.literal("record-evidence-and-micro-loop-entry"),
    evidence: evidenceInputSchema,
    entry: microLoopEntryInputSchema,
  }).strict(),
  z.object({
    type: z.literal("legacy-action"),
    action: actionSchema,
  }).strict(),
]);

export const eventV2Schema = z.object({
  eventVersion: z.literal(EVENT_VERSION_V2),
  eventId,
  commandId: id,
  revision: z.number().int().positive(),
  occurredAt: z.iso.datetime(),
  operation: eventV2OperationSchema,
}).strict();

export const captureLedgerSchema = z.object({
  captureLedgerVersion: z.literal(CAPTURE_LEDGER_VERSION),
  occurrences: z.array(seamOccurrenceSchema),
  entries: z.array(microLoopEntrySchema),
}).strict();

export const historyExportSchema = z.object({
  exportVersion: z.literal(EXPORT_VERSION_V2),
  sqlSchemaVersion: z.literal(3),
  eventFormatVersions: z.tuple([z.literal(1), z.literal(2)]),
  checkpointVersion: z.literal(1),
  captureLedgerVersion: z.literal(CAPTURE_LEDGER_VERSION),
  exportedAt: z.iso.datetime(),
  checkpoint: checkpointSchema,
  active: z.object({
    frame: frameSchema.nullable(),
    ancestors: z.array(frameSchema),
    returnPath: z.array(id),
  }).strict(),
  captureLedger: captureLedgerSchema,
}).strict();

export const occurrenceHistorySchema = z.object({
  occurrence: seamOccurrenceSchema,
  entries: z.array(microLoopEntrySchema),
  evidence: z.array(evidenceSchema),
  uncertainties: z.array(microLoopEntrySchema),
  resolutionRecorded: z.boolean(),
}).strict();

export const historyReportSchema = z.object({
  historyReportVersion: z.literal(HISTORY_REPORT_VERSION),
  checkpointRevision: z.number().int().nonnegative(),
  filter: z.object({
    conceptId: id.nullable(),
    occurrenceId: id.nullable(),
  }).strict(),
  occurrenceFrequency: z.number().int().nonnegative(),
  occurrences: z.array(occurrenceHistorySchema),
}).strict();

export const historyContextSchema = z.object({
  historyContextVersion: z.literal(HISTORY_CONTEXT_VERSION),
  checkpointRevision: z.number().int().nonnegative(),
  current: occurrenceHistorySchema,
  ancestorFrames: z.array(frameSchema),
  relatedConceptOccurrences: z.array(occurrenceHistorySchema),
}).strict();

export type Provenance = z.infer<typeof provenanceSchema>;
export type InstructionalOutcome = z.infer<typeof instructionalOutcomeSchema>;
export type SeamOccurrenceInput = z.infer<typeof seamOccurrenceInputSchema>;
export type SeamOccurrence = z.infer<typeof seamOccurrenceSchema>;
export type MicroLoopEntryInput = z.infer<typeof microLoopEntryInputSchema>;
export type MicroLoopEntry = z.infer<typeof microLoopEntrySchema>;
export type HistoryAction = z.infer<typeof historyActionSchema>;
export type CommandV2 = z.infer<typeof commandV2Schema>;
export type EventV2Operation = z.infer<typeof eventV2OperationSchema>;
export type EventV2 = z.infer<typeof eventV2Schema>;
export type CaptureLedger = z.infer<typeof captureLedgerSchema>;
export type HistoryExport = z.infer<typeof historyExportSchema>;
export type OccurrenceHistory = z.infer<typeof occurrenceHistorySchema>;
export type HistoryReport = z.infer<typeof historyReportSchema>;
export type HistoryContext = z.infer<typeof historyContextSchema>;
