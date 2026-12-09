import { z } from "zod";

export const COMMAND_VERSION = 1 as const;
export const EVENT_VERSION = 1 as const;
export const CHECKPOINT_VERSION = 1 as const;
export const EXPORT_VERSION = 1 as const;

const id = z.string().min(1).max(200);
const eventId = z.string().min(1).max(220);
const nonEmpty = z.string().min(1);

export const frameInputSchema = z.object({
  id,
  parentId: id.nullable(),
  prompt: nonEmpty,
  objective: nonEmpty,
  knownMisunderstanding: nonEmpty,
  abstractionLevel: nonEmpty,
  nextAction: nonEmpty,
}).strict();

export const assessmentSchema = z.object({
  factoring: z.enum(["correct", "incorrect", "not-applicable"]),
  explanation: z.enum(["correct", "incorrect", "not-applicable"]),
  outcome: z.enum(["qualifying", "non-qualifying"]),
}).strict();

export const evidenceInputSchema = z.object({
  id,
  frameId: id,
  itemVersion: nonEmpty,
  exactItem: nonEmpty,
  response: nonEmpty,
  assistance: z.enum(["none", "hint", "worked-example", "prompted"]),
  rubricVersion: nonEmpty,
  assessment: assessmentSchema,
}).strict();

export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hold"), frame: frameInputSchema }).strict(),
  z.object({ type: z.literal("descend"), frame: frameInputSchema }).strict(),
  z.object({
    type: z.literal("pause"),
    modality: z.enum(["visual", "symbolic", "verbal", "manipulative"]),
    nextAction: nonEmpty,
  }).strict(),
  z.object({ type: z.literal("resume") }).strict(),
  z.object({ type: z.literal("record-evidence"), evidence: evidenceInputSchema }).strict(),
  z.object({ type: z.literal("return"), childFrameId: id }).strict(),
  z.object({
    type: z.literal("resolve"),
    frameId: id,
    evidenceId: id,
    learnerAuthorized: z.literal(true),
  }).strict(),
]);

export const commandSchema = z.object({
  commandVersion: z.literal(COMMAND_VERSION),
  commandId: id,
  expectedRevision: z.number().int().nonnegative(),
  action: actionSchema,
}).strict();

export const frameSchema = frameInputSchema.extend({
  createdAt: z.iso.datetime(),
  status: z.enum(["open", "resolved"]),
}).strict();

export const pauseSchema = z.object({
  frameId: id,
  modality: z.enum(["visual", "symbolic", "verbal", "manipulative"]),
  nextAction: nonEmpty,
  pausedAt: z.iso.datetime(),
}).strict();

export const evidenceSchema = evidenceInputSchema.extend({
  recordedAt: z.iso.datetime(),
}).strict();

export const resolutionSchema = z.object({
  frameId: id,
  evidenceId: id,
  resolvedAt: z.iso.datetime(),
  learnerAuthorized: z.literal(true),
}).strict();

export const checkpointSchema = z.object({
  checkpointVersion: z.literal(CHECKPOINT_VERSION),
  learnerId: z.literal("local-learner"),
  revision: z.number().int().nonnegative(),
  activeFrameId: id.nullable(),
  frames: z.array(frameSchema),
  pause: pauseSchema.nullable(),
  evidence: z.array(evidenceSchema),
  resolutions: z.array(resolutionSchema),
}).strict();

export const eventSchema = z.object({
  eventVersion: z.literal(EVENT_VERSION),
  eventId,
  commandId: id,
  revision: z.number().int().positive(),
  occurredAt: z.iso.datetime(),
  action: actionSchema,
}).strict();

export const receiptSchema = z.object({
  receiptVersion: z.literal(1),
  commandId: id,
  eventId,
  revision: z.number().int().positive(),
  committedAt: z.iso.datetime(),
}).strict();

export const exportSchema = z.object({
  exportVersion: z.literal(EXPORT_VERSION),
  sqlSchemaVersion: z.number().int().positive(),
  eventFormatVersion: z.literal(EVENT_VERSION),
  checkpointVersion: z.literal(CHECKPOINT_VERSION),
  exportedAt: z.iso.datetime(),
  checkpoint: checkpointSchema,
  active: z.object({
    frame: frameSchema.nullable(),
    ancestors: z.array(frameSchema),
    returnPath: z.array(id),
  }).strict(),
}).strict();

export type FrameInput = z.infer<typeof frameInputSchema>;
export type EvidenceInput = z.infer<typeof evidenceInputSchema>;
export type Action = z.infer<typeof actionSchema>;
export type Command = z.infer<typeof commandSchema>;
export type Frame = z.infer<typeof frameSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Checkpoint = z.infer<typeof checkpointSchema>;
export type Event = z.infer<typeof eventSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type AmanuensisExport = z.infer<typeof exportSchema>;
