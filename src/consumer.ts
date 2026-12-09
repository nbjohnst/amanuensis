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
  sqlSchemaVersion: z.number().int().positive(),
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
  const active = value.active.frame;
  if ((active?.id ?? null) !== value.checkpoint.activeFrameId) {
    throw new Error("Active frame does not match checkpoint.activeFrameId.");
  }
  const expectedReturnPath = [...value.active.ancestors].reverse().map((item) => item.id);
  if (JSON.stringify(expectedReturnPath) !== JSON.stringify(value.active.returnPath)) {
    throw new Error("Return path does not match the ancestor chain.");
  }
  for (let index = 0; index < value.active.ancestors.length; index += 1) {
    const ancestor = value.active.ancestors[index];
    const child = value.active.ancestors[index + 1] ?? active;
    if (!ancestor || !child || child.parentId !== ancestor.id) {
      throw new Error("Ancestor chain is not contiguous.");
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
