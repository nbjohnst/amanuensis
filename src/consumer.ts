#!/usr/bin/env node
// Deliberately independent of Amanuensis application modules and its exported schemas.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const id = z.string().min(1);
const frame = z.object({
  id,
  parentId: id.nullable(),
  prompt: z.string().min(1),
  objective: z.string().min(1),
  knownMisunderstanding: z.string().min(1),
  abstractionLevel: z.string().min(1),
  nextAction: z.string().min(1),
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
  itemVersion: z.string().min(1),
  exactItem: z.string().min(1),
  response: z.string().min(1),
  assistance: z.enum(["none", "hint", "worked-example", "prompted"]),
  rubricVersion: z.string().min(1),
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
    nextAction: z.string().min(1),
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
const handoff = z.object({
  exportVersion: z.literal(1),
  sqlSchemaVersion: z.literal(2),
  eventFormatVersion: z.literal(1),
  checkpointVersion: z.literal(1),
  exportedAt: z.iso.datetime(),
  checkpoint,
  active: z.object({
    frame: frame.nullable(),
    ancestors: z.array(frame),
    returnPath: z.array(id),
  }).strict(),
}).strict();

export function validateHandoff(raw: unknown): z.infer<typeof handoff> {
  const value = handoff.parse(raw);
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
  const frameIds = new Set<string>();
  const framesById = new Map<string, z.infer<typeof frame>>();
  for (const item of value.checkpoint.frames) {
    if (frameIds.has(item.id)) throw new Error(`Duplicate frame ID: ${item.id}.`);
    frameIds.add(item.id);
    framesById.set(item.id, item);
  }
  const roots = value.checkpoint.frames.filter((item) => item.parentId === null);
  if (value.checkpoint.frames.length > 0 && roots.length !== 1) {
    throw new Error("A non-empty checkpoint must contain exactly one root frame.");
  }
  for (const item of value.checkpoint.frames) {
    const visited = new Set<string>();
    let cursor: z.infer<typeof frame> | undefined = item;
    while (cursor) {
      if (visited.has(cursor.id)) throw new Error("Checkpoint frame ancestry contains a cycle.");
      visited.add(cursor.id);
      if (cursor.parentId === null) break;
      const parent: z.infer<typeof frame> | undefined = framesById.get(cursor.parentId);
      if (!parent) throw new Error(`Checkpoint frame parent ${cursor.parentId} does not exist.`);
      cursor = parent;
    }
  }

  const active = value.active.frame;
  if ((active?.id ?? null) !== value.checkpoint.activeFrameId) {
    throw new Error("Active frame does not match checkpoint.activeFrameId.");
  }
  const checkpointActive = value.checkpoint.activeFrameId === null
    ? null
    : framesById.get(value.checkpoint.activeFrameId);
  if (value.checkpoint.activeFrameId !== null && !checkpointActive) {
    throw new Error("checkpoint.activeFrameId does not identify a checkpoint frame.");
  }
  if (!same(active, checkpointActive ?? null)) {
    throw new Error("Active frame content does not match the authoritative checkpoint frame.");
  }
  if (checkpointActive?.status === "resolved") {
    throw new Error("The active checkpoint frame cannot be resolved.");
  }

  const expectedAncestors: Array<z.infer<typeof frame>> = [];
  const visited = new Set<string>();
  let current = checkpointActive;
  while (current && current.parentId !== null) {
    if (visited.has(current.id)) throw new Error("Checkpoint frame ancestry contains a cycle.");
    visited.add(current.id);
    const parent = framesById.get(current.parentId);
    if (!parent) throw new Error(`Checkpoint frame parent ${current.parentId} does not exist.`);
    expectedAncestors.unshift(parent);
    current = parent;
  }
  if (!same(value.active.ancestors, expectedAncestors)) {
    throw new Error("Exported ancestors do not match checkpoint frame ancestry.");
  }
  const expectedReturnPath = [...expectedAncestors].reverse().map((item) => item.id);
  if (!same(expectedReturnPath, value.active.returnPath)) {
    throw new Error("Return path does not match the ancestor chain.");
  }

  const pause = value.checkpoint.pause;
  if (pause !== null) {
    if (!checkpointActive || pause.frameId !== checkpointActive.id) {
      throw new Error("Pause does not belong to the active checkpoint frame.");
    }
    if (pause.nextAction !== checkpointActive.nextAction) {
      throw new Error("Pause next action does not match the active checkpoint frame.");
    }
  }

  const evidenceIds = new Set<string>();
  for (const item of value.checkpoint.evidence) {
    if (evidenceIds.has(item.id)) throw new Error(`Duplicate evidence ID: ${item.id}.`);
    evidenceIds.add(item.id);
    if (!framesById.has(item.frameId)) throw new Error(`Evidence ${item.id} refers to an unknown frame.`);
  }

  const resolvedFrameIds = new Set<string>();
  for (const resolution of value.checkpoint.resolutions) {
    if (resolvedFrameIds.has(resolution.frameId)) {
      throw new Error(`Frame ${resolution.frameId} has duplicate resolutions.`);
    }
    resolvedFrameIds.add(resolution.frameId);
    const resolvedFrame = framesById.get(resolution.frameId);
    if (!resolvedFrame) throw new Error(`Resolution refers to unknown frame ${resolution.frameId}.`);
    if (resolvedFrame.status !== "resolved") throw new Error(`Resolution frame ${resolution.frameId} is not marked resolved.`);
    const selectedEvidence = value.checkpoint.evidence.find((item) => item.id === resolution.evidenceId);
    if (!selectedEvidence) throw new Error(`Resolution refers to unknown evidence ${resolution.evidenceId}.`);
    if (selectedEvidence.frameId !== resolution.frameId) {
      throw new Error(`Resolution evidence ${resolution.evidenceId} belongs to a different frame.`);
    }
    if (selectedEvidence.assistance !== "none"
      || selectedEvidence.assessment.factoring !== "correct"
      || selectedEvidence.assessment.explanation !== "correct"
      || selectedEvidence.assessment.outcome !== "qualifying") {
      throw new Error(`Resolution evidence ${resolution.evidenceId} is not qualifying.`);
    }
  }
  for (const item of value.checkpoint.frames) {
    if ((item.status === "resolved") !== resolvedFrameIds.has(item.id)) {
      throw new Error(`Frame ${item.id} status does not match its resolution ledger.`);
    }
  }

  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const path = process.argv[2];
  if (!path) {
    process.stderr.write("Usage: amanuensis-consumer <export.json>\n");
    process.exitCode = 2;
  } else {
    try {
      const value = validateHandoff(JSON.parse(readFileSync(resolve(path), "utf8")));
      process.stdout.write(`${JSON.stringify({
        valid: true,
        revision: value.checkpoint.revision,
        activePrompt: value.active.frame?.prompt ?? null,
        ancestors: value.active.ancestors.map((item) => item.prompt),
        nextAction: value.checkpoint.pause?.nextAction ?? value.active.frame?.nextAction ?? null,
      }, null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
