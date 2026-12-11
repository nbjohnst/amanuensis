import { z } from "zod";
import {
  historyContextSchema,
  historyExportSchema,
  occurrenceHistorySchema,
  type HistoryContext,
  type HistoryExport,
} from "../history-schema.js";
import { evidenceSchema, frameSchema, resolutionSchema } from "../schema.js";
import { tutorInvariant } from "./errors.js";

export const TUTOR_CONTEXT_VERSION = 1 as const;

const permittedOperationSchema = z.object({
  type: z.enum(["resume", "record-instruction", "record-evidence"]),
  authority: z.literal("learner-confirmation-required"),
  constraints: z.array(z.string().min(1)),
}).strict();

const tutorPauseSchema = z.discriminatedUnion("paused", [
  z.object({
    paused: z.literal(true),
    modality: z.enum(["visual", "symbolic", "verbal", "manipulative"]),
    nextAction: z.string().min(1),
    pausedAt: z.iso.datetime(),
  }).strict(),
  z.object({
    paused: z.literal(false),
    modality: z.null(),
    nextAction: z.string().min(1).nullable(),
    pausedAt: z.null(),
  }).strict(),
]);

export const tutorContextSchema = z.object({
  contextVersion: z.literal(TUTOR_CONTEXT_VERSION),
  sourceVersions: z.object({
    exportVersion: z.literal(2),
    sqlSchemaVersion: z.literal(3),
    eventFormatVersions: z.tuple([z.literal(1), z.literal(2)]),
    checkpointVersion: z.literal(1),
    captureLedgerVersion: z.literal(1),
  }).strict(),
  revision: z.number().int().nonnegative(),
  navigationKind: z.enum(["legacy", "h1-native"]),
  activeFrame: frameSchema.nullable(),
  ancestors: z.array(frameSchema),
  returnPath: z.array(z.string().min(1)),
  pause: tutorPauseSchema,
  nextAction: z.string().min(1).nullable(),
  occurrenceHistory: occurrenceHistorySchema.nullable(),
  evidence: z.array(evidenceSchema),
  resolutions: z.array(resolutionSchema),
  unresolvedUncertainty: occurrenceHistorySchema.shape.uncertainties,
  permittedImmediateOperations: z.array(permittedOperationSchema),
}).strict();

export type TutorContext = z.infer<typeof tutorContextSchema>;
export type PermittedOperation = z.infer<typeof permittedOperationSchema>;

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function operationsFor(
  exported: HistoryExport,
  nativeOccurrence: boolean,
): PermittedOperation[] {
  if (exported.active.frame === null) return [];
  if (exported.checkpoint.pause !== null) {
    return [{
      type: "resume",
      authority: "learner-confirmation-required",
      constraints: [
        "The learner must explicitly authorize resuming the paused study.",
        "The trusted CLI receipt is the only proof that resume committed.",
      ],
    }];
  }

  const operations: PermittedOperation[] = [];
  if (nativeOccurrence) {
    operations.push({
      type: "record-instruction",
      authority: "learner-confirmation-required",
      constraints: [
        "The entry must target the active occurrence.",
        "The recorded content must exactly equal the instruction displayed to the learner.",
      ],
    });
  }
  operations.push({
    type: "record-evidence",
    authority: "learner-confirmation-required",
    constraints: [
      "Evidence must target the active frame.",
      "The exact item is the active prompt and the response is the learner message verbatim.",
      nativeOccurrence
        ? "Evidence and its learner-response entry commit atomically."
        : "This legacy frame has no occurrence history; do not invent an occurrence identity.",
    ],
  });
  return operations;
}

export function buildTutorContext(
  rawExport: unknown,
  rawHistoryContext?: unknown,
): TutorContext {
  const exported = historyExportSchema.parse(rawExport);
  const active = exported.active.frame;
  const activeOccurrence = active === null
    ? undefined
    : exported.captureLedger.occurrences.find((item) => item.frameId === active.id);

  let selectedHistory: HistoryContext | undefined;
  if (rawHistoryContext !== undefined) {
    selectedHistory = historyContextSchema.parse(rawHistoryContext);
    tutorInvariant(
      selectedHistory.checkpointRevision === exported.checkpoint.revision,
      "CONTEXT_REVISION_CHANGED",
      "Navigation and occurrence history were read at different revisions.",
    );
    tutorInvariant(
      activeOccurrence !== undefined
        && selectedHistory.current.occurrence.occurrenceId === activeOccurrence.occurrenceId,
      "CONTEXT_OCCURRENCE_MISMATCH",
      "Selected occurrence history does not belong to the active frame.",
    );
    tutorInvariant(
      same(selectedHistory.ancestorFrames, exported.active.ancestors),
      "CONTEXT_ANCESTRY_MISMATCH",
      "Selected occurrence ancestry does not match authoritative navigation.",
    );
    tutorInvariant(
      selectedHistory.relatedConceptOccurrences.length === 0,
      "UNSCOPED_HISTORY",
      "Tutor context must not include related concept history unless separately authorized.",
    );
  } else {
    tutorInvariant(
      activeOccurrence === undefined,
      "HISTORY_CONTEXT_REQUIRED",
      "An H1-native active frame requires its scoped history-context projection.",
    );
  }

  const pause = exported.checkpoint.pause === null
    ? {
        paused: false as const,
        modality: null,
        nextAction: active?.nextAction ?? null,
        pausedAt: null,
      }
    : {
        paused: true as const,
        modality: exported.checkpoint.pause.modality,
        nextAction: exported.checkpoint.pause.nextAction,
        pausedAt: exported.checkpoint.pause.pausedAt,
      };
  const activeEvidence = active === null
    ? []
    : exported.checkpoint.evidence.filter((item) => item.frameId === active.id);
  const activeResolutions = active === null
    ? []
    : exported.checkpoint.resolutions.filter((item) => item.frameId === active.id);

  return tutorContextSchema.parse({
    contextVersion: TUTOR_CONTEXT_VERSION,
    sourceVersions: {
      exportVersion: exported.exportVersion,
      sqlSchemaVersion: exported.sqlSchemaVersion,
      eventFormatVersions: exported.eventFormatVersions,
      checkpointVersion: exported.checkpointVersion,
      captureLedgerVersion: exported.captureLedgerVersion,
    },
    revision: exported.checkpoint.revision,
    navigationKind: activeOccurrence === undefined ? "legacy" : "h1-native",
    activeFrame: active,
    ancestors: exported.active.ancestors,
    returnPath: exported.active.returnPath,
    pause,
    nextAction: pause.nextAction,
    occurrenceHistory: selectedHistory?.current ?? null,
    evidence: activeEvidence,
    resolutions: activeResolutions,
    unresolvedUncertainty: selectedHistory?.current.uncertainties ?? [],
    permittedImmediateOperations: operationsFor(exported, activeOccurrence !== undefined),
  });
}
