import { AmanuensisError, invariant } from "./errors.js";
import {
  CHECKPOINT_VERSION,
  checkpointSchema,
  eventSchema,
  type Action,
  type Checkpoint,
  type Event,
  type Frame,
} from "./schema.js";

export function initialCheckpoint(): Checkpoint {
  return {
    checkpointVersion: CHECKPOINT_VERSION,
    learnerId: "local-learner",
    revision: 0,
    activeFrameId: null,
    frames: [],
    pause: null,
    evidence: [],
    resolutions: [],
  };
}

function frameById(state: Checkpoint, id: string): Frame | undefined {
  return state.frames.find((frame) => frame.id === id);
}

function assertNotPaused(state: Checkpoint): void {
  invariant(state.pause === null, "PAUSED", "Resume the paused study before taking this action.");
}

export function applyAction(
  prior: Checkpoint,
  action: Action,
  occurredAt: string,
): Checkpoint {
  const state = structuredClone(checkpointSchema.parse(prior));

  switch (action.type) {
    case "hold": {
      assertNotPaused(state);
      invariant(state.activeFrameId === null, "ACTIVE_FRAME_EXISTS", "A root seam is already active.");
      invariant(action.frame.parentId === null, "INVALID_PARENT", "A held root seam cannot have a parent.");
      invariant(!frameById(state, action.frame.id), "DUPLICATE_FRAME", `Frame ${action.frame.id} already exists.`);
      state.frames.push({ ...action.frame, createdAt: occurredAt, status: "open" });
      state.activeFrameId = action.frame.id;
      break;
    }
    case "descend": {
      assertNotPaused(state);
      invariant(state.activeFrameId !== null, "NO_ACTIVE_FRAME", "There is no active seam to descend from.");
      invariant(action.frame.parentId === state.activeFrameId, "INVALID_PARENT", "The new frame parent must be the active frame.");
      invariant(!frameById(state, action.frame.id), "DUPLICATE_FRAME", `Frame ${action.frame.id} already exists.`);
      state.frames.push({ ...action.frame, createdAt: occurredAt, status: "open" });
      state.activeFrameId = action.frame.id;
      break;
    }
    case "pause": {
      invariant(state.activeFrameId !== null, "NO_ACTIVE_FRAME", "There is no active seam to pause.");
      invariant(state.pause === null, "ALREADY_PAUSED", "Study is already paused.");
      const active = frameById(state, state.activeFrameId);
      invariant(active, "CORRUPT_STATE", "The active frame does not exist.");
      invariant(action.nextAction === active.nextAction, "NEXT_ACTION_MISMATCH", "Pause next action must exactly match the active frame.");
      state.pause = {
        frameId: active.id,
        modality: action.modality,
        nextAction: action.nextAction,
        pausedAt: occurredAt,
      };
      break;
    }
    case "resume": {
      invariant(state.pause !== null, "NOT_PAUSED", "Study is not paused.");
      invariant(state.pause.frameId === state.activeFrameId, "CORRUPT_STATE", "The pause does not belong to the active frame.");
      state.pause = null;
      break;
    }
    case "record-evidence": {
      assertNotPaused(state);
      invariant(state.activeFrameId !== null, "NO_ACTIVE_FRAME", "There is no active seam for this evidence.");
      invariant(action.evidence.frameId === state.activeFrameId, "WRONG_EVIDENCE_FRAME", "Evidence must be tied to the active seam.");
      invariant(!state.evidence.some((item) => item.id === action.evidence.id), "DUPLICATE_EVIDENCE", `Evidence ${action.evidence.id} already exists.`);
      state.evidence.push({ ...action.evidence, recordedAt: occurredAt });
      break;
    }
    case "return": {
      assertNotPaused(state);
      invariant(state.activeFrameId === action.childFrameId, "NOT_ACTIVE_CHILD", "Only the active child may return.");
      const child = frameById(state, action.childFrameId);
      invariant(child, "CORRUPT_STATE", "The active child does not exist.");
      invariant(child.parentId !== null, "ROOT_CANNOT_RETURN", "The root seam has no parent to restore.");
      const parent = frameById(state, child.parentId);
      invariant(parent, "CORRUPT_STATE", "The parent frame does not exist.");
      invariant(parent.status === "open", "PARENT_RESOLVED", "A resolved parent cannot be restored.");
      state.activeFrameId = parent.id;
      break;
    }
    case "resolve": {
      assertNotPaused(state);
      invariant(state.activeFrameId === action.frameId, "NOT_ACTIVE_FRAME", "Only the active seam may be resolved.");
      const frame = frameById(state, action.frameId);
      invariant(frame, "CORRUPT_STATE", "The frame to resolve does not exist.");
      invariant(frame.status === "open", "ALREADY_RESOLVED", "The seam is already resolved.");
      const evidence = state.evidence.find((item) => item.id === action.evidenceId);
      invariant(evidence, "EVIDENCE_NOT_FOUND", `Evidence ${action.evidenceId} does not exist.`);
      invariant(evidence.frameId === frame.id, "WRONG_EVIDENCE_FRAME", "Resolution evidence must be tied to this seam.");
      invariant(evidence.assistance === "none", "ASSISTED_EVIDENCE", "Resolution requires an unassisted attempt.");
      invariant(evidence.assessment.factoring === "correct", "FACTORING_NOT_CORRECT", "Resolution requires correct factoring.");
      invariant(evidence.assessment.explanation === "correct", "EXPLANATION_NOT_CORRECT", "Resolution requires a correct AC-method explanation.");
      invariant(evidence.assessment.outcome === "qualifying", "NON_QUALIFYING_EVIDENCE", "The selected evidence is not qualifying.");
      frame.status = "resolved";
      state.resolutions.push({
        frameId: frame.id,
        evidenceId: evidence.id,
        resolvedAt: occurredAt,
        learnerAuthorized: true,
      });
      state.activeFrameId = null;
      break;
    }
    default: {
      const neverAction: never = action;
      throw new AmanuensisError("UNKNOWN_ACTION", `Unknown action: ${JSON.stringify(neverAction)}`);
    }
  }

  state.revision += 1;
  return checkpointSchema.parse(state);
}

export function replayEvents(events: readonly unknown[]): Checkpoint {
  let state = initialCheckpoint();
  for (const raw of events) {
    const candidate = raw as { eventVersion?: unknown };
    if (candidate?.eventVersion !== 1) {
      throw new AmanuensisError("UNKNOWN_EVENT_VERSION", `Cannot replay event version ${String(candidate?.eventVersion)}.`);
    }
    const event = eventSchema.parse(raw);
    invariant(event.revision === state.revision + 1, "EVENT_REVISION_GAP", `Expected event revision ${state.revision + 1}, received ${event.revision}.`);
    state = applyAction(state, event.action, event.occurredAt);
    invariant(state.revision === event.revision, "EVENT_REVISION_MISMATCH", "Replayed revision does not match the recorded event.");
  }
  return state;
}

export function ancestorsFor(state: Checkpoint, frameId = state.activeFrameId): Frame[] {
  if (frameId === null) return [];
  const result: Frame[] = [];
  let current = frameById(state, frameId);
  invariant(current, "CORRUPT_STATE", `Frame ${frameId} does not exist.`);
  while (current.parentId !== null) {
    const parent: Frame | undefined = frameById(state, current.parentId);
    invariant(parent, "CORRUPT_STATE", `Parent ${current.parentId} does not exist.`);
    result.unshift(parent);
    current = parent;
  }
  return result;
}

export function activeFrame(state: Checkpoint): Frame | null {
  if (state.activeFrameId === null) return null;
  const frame = frameById(state, state.activeFrameId);
  invariant(frame, "CORRUPT_STATE", "The active frame does not exist.");
  return frame;
}
