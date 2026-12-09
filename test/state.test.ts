import assert from "node:assert/strict";
import { test } from "node:test";
import { commandSchema } from "../src/schema.js";
import { applyAction, ancestorsFor, initialCheckpoint } from "../src/state.js";
import { fixture } from "./helpers.js";

const timestamp = "2026-01-02T03:04:05.000Z";

test("in-memory transitions preserve the nested return path", () => {
  let state = initialCheckpoint();
  for (const name of ["01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json"]) {
    const command = commandSchema.parse(fixture(name));
    state = applyAction(state, command.action, timestamp);
  }

  assert.equal(state.revision, 4);
  assert.equal(state.activeFrameId, "seam-negative-product");
  assert.deepEqual(ancestorsFor(state).map((frame) => frame.id), ["seam-ac-method", "seam-product-sum"]);
  assert.deepEqual(state.pause, {
    frameId: "seam-negative-product",
    modality: "visual",
    nextAction: "Draw four groups of −1.",
    pausedAt: timestamp,
  });

  for (const name of ["05-resume.json", "06-evidence-sign.json", "07-return-to-integers.json"]) {
    const command = commandSchema.parse(fixture(name));
    state = applyAction(state, command.action, timestamp);
  }
  assert.equal(state.activeFrameId, "seam-product-sum");

  for (const name of ["08-evidence-pair.json", "09-return-to-ac.json"]) {
    const command = commandSchema.parse(fixture(name));
    state = applyAction(state, command.action, timestamp);
  }
  assert.equal(state.activeFrameId, "seam-ac-method");
  assert.equal(state.frames.find((frame) => frame.id === "seam-ac-method")?.status, "open");
});

test("only the active child can return and paused study permits only resume", () => {
  let state = initialCheckpoint();
  for (const name of ["01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json"]) {
    const command = commandSchema.parse(fixture(name));
    state = applyAction(state, command.action, timestamp);
  }
  assert.throws(
    () => applyAction(state, { type: "return", childFrameId: "seam-product-sum" }, timestamp),
    { message: "Resume the paused study before taking this action." },
  );
  state = applyAction(state, { type: "resume" }, timestamp);
  assert.throws(
    () => applyAction(state, { type: "return", childFrameId: "seam-product-sum" }, timestamp),
    { message: "Only the active child may return." },
  );
});

test("resolution requires separate qualifying evidence and learner authorization", () => {
  let state = initialCheckpoint();
  for (const name of [
    "01-hold-ac.json", "02-descend-integers.json", "03-descend-sign.json", "04-pause-visual.json",
    "05-resume.json", "06-evidence-sign.json", "07-return-to-integers.json", "08-evidence-pair.json",
    "09-return-to-ac.json", "10-assisted-original.json",
  ]) {
    const command = commandSchema.parse(fixture(name));
    state = applyAction(state, command.action, timestamp);
  }
  assert.throws(
    () => applyAction(state, {
      type: "resolve",
      frameId: "seam-ac-method",
      evidenceId: "evidence-ac-assisted",
      learnerAuthorized: true,
    }, timestamp),
    { message: "Resolution requires an unassisted attempt." },
  );
  const transfer = commandSchema.parse(fixture("11-unhinted-transfer.json"));
  state = applyAction(state, transfer.action, timestamp);
  const resolveCommand = commandSchema.parse(fixture("12-resolve-ac.json"));
  state = applyAction(state, resolveCommand.action, timestamp);
  assert.equal(state.activeFrameId, null);
  assert.equal(state.frames[0]?.status, "resolved");
  assert.equal(state.resolutions[0]?.evidenceId, "evidence-ac-transfer");
});
