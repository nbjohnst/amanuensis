#!/usr/bin/env node
// Deliberately independent of Amanuensis application modules and exported schemas.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const id = z.string().min(1);
const nonEmpty = z.string().min(1);
const frame = z.object({
  id,
  parentId: id.nullable(),
  prompt: nonEmpty,
  objective: nonEmpty,
  knownMisunderstanding: nonEmpty,
  abstractionLevel: nonEmpty,
  nextAction: nonEmpty,
  createdAt: z.iso.datetime(),
  status: z.enum(["open", "resolved"]),
}).strict();
const assessment = z.object({
  factoring: z.enum(["correct", "incorrect", "not-applicable"]),
  explanation: z.enum(["correct", "incorrect", "not-applicable"]),
  outcome: z.enum(["qualifying", "non-qualifying"]),
}).strict();
const evidence = z.object({
  id,
  frameId: id,
  itemVersion: nonEmpty,
  exactItem: nonEmpty,
  response: nonEmpty,
  assistance: z.enum(["none", "hint", "worked-example", "prompted"]),
  rubricVersion: nonEmpty,
  assessment,
  recordedAt: z.iso.datetime(),
}).strict();
const checkpoint = z.object({
  checkpointVersion: z.literal(1),
  learnerId: z.literal("local-learner"),
  revision: z.number().int().nonnegative(),
  activeFrameId: id.nullable(),
  frames: z.array(frame),
  pause: z.object({
    frameId: id,
    modality: z.enum(["visual", "symbolic", "verbal", "manipulative"]),
    nextAction: nonEmpty,
    pausedAt: z.iso.datetime(),
  }).strict().nullable(),
  evidence: z.array(evidence),
  resolutions: z.array(z.object({
    frameId: id,
    evidenceId: id,
    resolvedAt: z.iso.datetime(),
    learnerAuthorized: z.literal(true),
  }).strict()),
}).strict();
const provenance = z.object({
  provenanceVersion: z.literal(1),
  basis: z.enum(["observed", "generated", "inferred"]),
  sourceType: z.enum(["learner", "human-tutor", "tutor-model", "trusted-host"]),
  sourceId: id.nullable(),
}).strict();
const occurrence = z.object({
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
  provenance,
  status: z.enum(["held", "paused", "returned", "resolved"]),
  eventId: id,
  eventRevision: z.number().int().positive(),
  recordedAt: z.iso.datetime(),
}).strict();
const outcomes = z.enum([
  "recognition",
  "prompted-correctness",
  "independent-application",
  "independent-explanation",
  "reconstruction",
  "delayed-retention",
]);
const entry = z.object({
  entryId: id,
  occurrenceId: id,
  loopId: id,
  parentLoopId: id.nullable(),
  attemptId: id.nullable(),
  phase: z.enum(["identify", "decompose", "buttress", "verify", "reintegrate"]),
  contentType: z.enum(["explanation", "analogy", "exercise", "learner-response", "assessment", "uncertainty", "other"]),
  exactContent: nonEmpty,
  evidenceId: id.nullable(),
  outcomes: z.array(outcomes),
  provenance,
  eventId: id,
  eventRevision: z.number().int().positive(),
  recordedAt: z.iso.datetime(),
}).strict();
const handoff = z.object({
  exportVersion: z.literal(2),
  sqlSchemaVersion: z.literal(3),
  eventFormatVersions: z.tuple([z.literal(1), z.literal(2)]),
  checkpointVersion: z.literal(1),
  captureLedgerVersion: z.literal(1),
  exportedAt: z.iso.datetime(),
  checkpoint,
  active: z.object({
    frame: frame.nullable(),
    ancestors: z.array(frame),
    returnPath: z.array(id),
  }).strict(),
  captureLedger: z.object({
    captureLedgerVersion: z.literal(1),
    occurrences: z.array(occurrence),
    entries: z.array(entry),
  }).strict(),
}).strict();

export function validateHistoryHandoff(raw: unknown): z.infer<typeof handoff> {
  const value = handoff.parse(raw);
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
  const frames = new Map<string, z.infer<typeof frame>>();
  for (const item of value.checkpoint.frames) {
    if (frames.has(item.id)) throw new Error(`Duplicate frame ID: ${item.id}.`);
    frames.set(item.id, item);
  }
  for (const item of value.checkpoint.frames) {
    const visited = new Set<string>();
    let cursor: z.infer<typeof frame> | undefined = item;
    while (cursor) {
      if (visited.has(cursor.id)) throw new Error("Checkpoint frame ancestry contains a cycle.");
      visited.add(cursor.id);
      if (cursor.parentId === null) break;
      cursor = frames.get(cursor.parentId);
      if (!cursor) throw new Error(`Checkpoint frame parent ${item.parentId} does not exist.`);
    }
  }

  const active = value.checkpoint.activeFrameId === null ? null : frames.get(value.checkpoint.activeFrameId);
  if (value.checkpoint.activeFrameId !== null && !active) throw new Error("The active frame does not exist.");
  if (!same(value.active.frame, active ?? null)) throw new Error("Active frame content does not match the checkpoint.");
  const expectedAncestors: Array<z.infer<typeof frame>> = [];
  let cursor = active;
  while (cursor?.parentId) {
    const parent = frames.get(cursor.parentId);
    if (!parent) throw new Error(`Checkpoint frame parent ${cursor.parentId} does not exist.`);
    expectedAncestors.unshift(parent);
    cursor = parent;
  }
  if (!same(value.active.ancestors, expectedAncestors)) throw new Error("Exported ancestors do not match checkpoint ancestry.");
  if (!same(value.active.returnPath, [...expectedAncestors].reverse().map((item) => item.id))) {
    throw new Error("Return path does not match checkpoint ancestry.");
  }

  const evidenceById = new Map(value.checkpoint.evidence.map((item) => [item.id, item]));
  if (evidenceById.size !== value.checkpoint.evidence.length) throw new Error("Evidence IDs are not unique.");
  const occurrences = new Map<string, z.infer<typeof occurrence>>();
  const occurrenceFrames = new Set<string>();
  let priorOccurrenceRevision = 0;
  for (const item of value.captureLedger.occurrences) {
    if (occurrences.has(item.occurrenceId)) throw new Error(`Duplicate occurrence ID: ${item.occurrenceId}.`);
    if (occurrenceFrames.has(item.frameId)) throw new Error(`Frame ${item.frameId} has duplicate occurrences.`);
    const linkedFrame = frames.get(item.frameId);
    if (!linkedFrame) throw new Error(`Occurrence ${item.occurrenceId} refers to an unknown frame.`);
    if (item.exactFracture !== linkedFrame.prompt || item.abstractionLevel !== linkedFrame.abstractionLevel) {
      throw new Error(`Occurrence ${item.occurrenceId} contradicts its frame.`);
    }
    if (item.parentOccurrenceId !== null && !occurrences.has(item.parentOccurrenceId)) {
      throw new Error(`Occurrence ${item.occurrenceId} refers to an unknown or later parent occurrence.`);
    }
    if (item.parentOccurrenceId !== null) {
      const parentOccurrence = occurrences.get(item.parentOccurrenceId)!;
      if (linkedFrame.parentId !== parentOccurrence.frameId) {
        throw new Error(`Occurrence ${item.occurrenceId} parent does not match its frame ancestry.`);
      }
    }
    if (item.eventRevision <= priorOccurrenceRevision || item.eventRevision > value.checkpoint.revision) {
      throw new Error("Occurrence revisions are not strictly ordered within the checkpoint revision.");
    }
    if ((item.status === "resolved") !== value.checkpoint.resolutions.some((resolution) => resolution.frameId === item.frameId)) {
      throw new Error(`Occurrence ${item.occurrenceId} status does not match checkpoint resolution records.`);
    }
    occurrences.set(item.occurrenceId, item);
    occurrenceFrames.add(item.frameId);
    priorOccurrenceRevision = item.eventRevision;
  }

  const activeAncestorIds = new Set(expectedAncestors.map((item) => item.id));
  for (const item of value.captureLedger.occurrences) {
    const linkedFrame = frames.get(item.frameId)!;
    const expectedStatus = linkedFrame.status === "resolved"
      ? "resolved"
      : item.frameId === value.checkpoint.activeFrameId
        ? value.checkpoint.pause?.frameId === item.frameId ? "paused" : "held"
        : activeAncestorIds.has(item.frameId)
          ? "held"
          : "returned";
    if (item.status !== expectedStatus) {
      throw new Error(`Occurrence ${item.occurrenceId} status does not match checkpoint navigation.`);
    }
  }

  const entries = new Set<string>();
  const loops = new Map<string, { occurrenceId: string; parentLoopId: string | null }>();
  let priorEntryRevision = 0;
  for (const item of value.captureLedger.entries) {
    if (entries.has(item.entryId)) throw new Error(`Duplicate entry ID: ${item.entryId}.`);
    const linkedOccurrence = occurrences.get(item.occurrenceId);
    if (!linkedOccurrence) throw new Error(`Entry ${item.entryId} refers to an unknown occurrence.`);
    if (new Set(item.outcomes).size !== item.outcomes.length) throw new Error(`Entry ${item.entryId} repeats an outcome.`);
    const existingLoop = loops.get(item.loopId);
    if (existingLoop && (existingLoop.occurrenceId !== item.occurrenceId || existingLoop.parentLoopId !== item.parentLoopId)) {
      throw new Error(`Loop ${item.loopId} has contradictory metadata.`);
    }
    if (item.parentLoopId !== null) {
      const parent = loops.get(item.parentLoopId);
      if (!parent || parent.occurrenceId !== item.occurrenceId) throw new Error(`Entry ${item.entryId} has an invalid parent loop.`);
    }
    if (item.evidenceId !== null) {
      const linkedEvidence = evidenceById.get(item.evidenceId);
      if (!linkedEvidence || linkedEvidence.frameId !== linkedOccurrence.frameId) {
        throw new Error(`Entry ${item.entryId} has an invalid evidence reference.`);
      }
      if (item.contentType === "learner-response" && item.exactContent !== linkedEvidence.response) {
        throw new Error(`Entry ${item.entryId} contradicts its linked evidence response.`);
      }
      const hasIndependentOutcome = item.outcomes.some(
        (outcome) => outcome === "independent-application" || outcome === "independent-explanation",
      );
      if (linkedEvidence.assistance !== "none" && hasIndependentOutcome) {
        throw new Error(`Entry ${item.entryId} claims an independent outcome from assisted evidence.`);
      }
      if (linkedEvidence.assistance === "none" && item.outcomes.includes("prompted-correctness")) {
        throw new Error(`Entry ${item.entryId} labels unassisted evidence as prompted correctness.`);
      }
      const hasCorrectAssessment = linkedEvidence.assessment.factoring === "correct"
        || linkedEvidence.assessment.explanation === "correct";
      if (item.outcomes.includes("prompted-correctness") && !hasCorrectAssessment) {
        throw new Error(`Entry ${item.entryId} claims prompted correctness without a correct assessment component.`);
      }
    }
    if (item.contentType === "learner-response"
      && (item.provenance.sourceType !== "learner" || item.provenance.basis !== "observed")) {
      throw new Error(`Entry ${item.entryId} has invalid learner-response provenance.`);
    }
    if (item.eventRevision <= priorEntryRevision || item.eventRevision > value.checkpoint.revision) {
      throw new Error("Entry revisions are not strictly ordered within the checkpoint revision.");
    }
    entries.add(item.entryId);
    loops.set(item.loopId, { occurrenceId: item.occurrenceId, parentLoopId: item.parentLoopId });
    priorEntryRevision = item.eventRevision;
  }
  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const path = process.argv[2];
  if (!path) {
    process.stderr.write("Usage: amanuensis-history-consumer <export-v2.json>\n");
    process.exitCode = 2;
  } else {
    try {
      const value = validateHistoryHandoff(JSON.parse(readFileSync(resolve(path), "utf8")));
      process.stdout.write(`${JSON.stringify({
        valid: true,
        revision: value.checkpoint.revision,
        activePrompt: value.active.frame?.prompt ?? null,
        occurrences: value.captureLedger.occurrences.length,
        entries: value.captureLedger.entries.length,
      }, null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
