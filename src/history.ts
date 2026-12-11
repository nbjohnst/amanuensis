import { AmanuensisError, invariant } from "./errors.js";
import {
  CAPTURE_LEDGER_VERSION,
  captureLedgerSchema,
  eventV2Schema,
  type CaptureLedger,
  type EventV2,
  type EventV2Operation,
  type MicroLoopEntryInput,
  type SeamOccurrenceInput,
} from "./history-schema.js";
import {
  eventSchema,
  checkpointSchema,
  type Action,
  type Checkpoint,
  type Evidence,
  type Event,
} from "./schema.js";
import { applyAction, initialCheckpoint } from "./state.js";

export type AnyEvent = Event | EventV2;

export interface ReplayResult {
  checkpoint: Checkpoint;
  captureLedger: CaptureLedger;
}

export interface EventMetadata {
  eventId: string;
  revision: number;
  occurredAt: string;
}

export function initialCaptureLedger(): CaptureLedger {
  return {
    captureLedgerVersion: CAPTURE_LEDGER_VERSION,
    occurrences: [],
    entries: [],
  };
}

function occurrenceForFrame(ledger: CaptureLedger, frameId: string) {
  return ledger.occurrences.find((occurrence) => occurrence.frameId === frameId);
}

function updateOccurrenceStatus(
  ledger: CaptureLedger,
  frameId: string,
  status: "held" | "paused" | "returned" | "resolved",
): void {
  const occurrence = occurrenceForFrame(ledger, frameId);
  if (occurrence) occurrence.status = status;
}

function addOccurrence(
  prior: Checkpoint,
  ledger: CaptureLedger,
  input: SeamOccurrenceInput,
  operation: Extract<EventV2Operation, { type: "hold-occurrence" | "descend-occurrence" }>,
  metadata: EventMetadata,
): void {
  invariant(
    !ledger.occurrences.some((item) => item.occurrenceId === input.occurrenceId),
    "DUPLICATE_OCCURRENCE",
    `Occurrence ${input.occurrenceId} already exists.`,
  );
  invariant(
    !ledger.occurrences.some((item) => item.frameId === input.frameId),
    "FRAME_OCCURRENCE_EXISTS",
    `Frame ${input.frameId} already has an occurrence.`,
  );
  invariant(input.frameId === operation.frame.id, "OCCURRENCE_FRAME_MISMATCH", "Occurrence frameId must match the navigation frame.");
  invariant(input.exactFracture === operation.frame.prompt, "OCCURRENCE_PROMPT_MISMATCH", "Occurrence exactFracture must match the frame prompt.");
  invariant(input.abstractionLevel === operation.frame.abstractionLevel, "OCCURRENCE_ABSTRACTION_MISMATCH", "Occurrence abstraction level must match the frame.");

  if (operation.type === "hold-occurrence") {
    invariant(input.parentOccurrenceId === null, "INVALID_PARENT_OCCURRENCE", "A root occurrence cannot have a parent occurrence.");
    invariant(input.parentObjective === operation.frame.objective, "PARENT_OBJECTIVE_MISMATCH", "A root occurrence parentObjective must preserve its frame objective.");
  } else {
    invariant(prior.activeFrameId !== null, "NO_ACTIVE_FRAME", "There is no active seam for the occurrence parent.");
    const parent = occurrenceForFrame(ledger, prior.activeFrameId);
    if (parent) {
      invariant(input.parentOccurrenceId === parent.occurrenceId, "INVALID_PARENT_OCCURRENCE", "The occurrence parent must match the active frame occurrence.");
    } else {
      invariant(input.parentOccurrenceId === null, "INVALID_PARENT_OCCURRENCE", "A legacy parent without occurrence history must preserve an unknown parent occurrence.");
    }
    const parentFrame = prior.frames.find((frame) => frame.id === prior.activeFrameId);
    invariant(parentFrame, "CORRUPT_STATE", "The active parent frame does not exist.");
    invariant(input.parentObjective === parentFrame.objective, "PARENT_OBJECTIVE_MISMATCH", "Occurrence parentObjective must preserve the active parent objective.");
  }

  ledger.occurrences.push({
    ...input,
    status: "held",
    eventId: metadata.eventId,
    eventRevision: metadata.revision,
    recordedAt: metadata.occurredAt,
  });
}

function addEntry(
  state: Checkpoint,
  ledger: CaptureLedger,
  input: MicroLoopEntryInput,
  metadata: EventMetadata,
): void {
  invariant(!ledger.entries.some((item) => item.entryId === input.entryId), "DUPLICATE_MICRO_LOOP_ENTRY", `Entry ${input.entryId} already exists.`);
  const occurrence = ledger.occurrences.find((item) => item.occurrenceId === input.occurrenceId);
  invariant(occurrence, "OCCURRENCE_NOT_FOUND", `Occurrence ${input.occurrenceId} does not exist.`);
  invariant(
    state.activeFrameId === occurrence.frameId,
    "INACTIVE_OCCURRENCE",
    `Occurrence ${input.occurrenceId} is not the active learning frame.`,
  );
  invariant(state.pause === null, "PAUSED", "Resume the paused study before recording instructional history.");

  const sameLoopEntries = ledger.entries.filter((item) => item.loopId === input.loopId);
  for (const item of sameLoopEntries) {
    invariant(item.occurrenceId === input.occurrenceId, "LOOP_OCCURRENCE_MISMATCH", `Loop ${input.loopId} belongs to a different occurrence.`);
    invariant(item.parentLoopId === input.parentLoopId, "LOOP_PARENT_MISMATCH", `Loop ${input.loopId} has inconsistent parent metadata.`);
  }
  if (input.parentLoopId !== null) {
    invariant(input.parentLoopId !== input.loopId, "LOOP_CYCLE", "A loop cannot be its own parent.");
    const parentEntry = ledger.entries.find((item) => item.loopId === input.parentLoopId);
    invariant(parentEntry, "PARENT_LOOP_NOT_FOUND", `Parent loop ${input.parentLoopId} does not exist.`);
    invariant(parentEntry.occurrenceId === input.occurrenceId, "CROSS_OCCURRENCE_LOOP_REFERENCE", "Parent loops must belong to the same occurrence.");
  }

  if (input.contentType === "learner-response") {
    invariant(input.provenance.sourceType === "learner", "INVALID_LEARNER_RESPONSE_PROVENANCE", "A learner response must identify the learner as its source.");
    invariant(input.provenance.basis === "observed", "INVALID_LEARNER_RESPONSE_PROVENANCE", "A learner response must be observed, not generated or inferred.");
  }
  if (input.evidenceId !== null) {
    const evidence = state.evidence.find((item) => item.id === input.evidenceId);
    invariant(evidence, "EVIDENCE_NOT_FOUND", `Evidence ${input.evidenceId} does not exist.`);
    invariant(evidence.frameId === occurrence.frameId, "CROSS_OCCURRENCE_EVIDENCE", "Linked evidence must belong to the occurrence frame.");
    assertEvidenceEntryConsistency(input, evidence);
  }

  ledger.entries.push({
    ...input,
    eventId: metadata.eventId,
    eventRevision: metadata.revision,
    recordedAt: metadata.occurredAt,
  });
}

function assertEvidenceEntryConsistency(input: MicroLoopEntryInput, evidence: Evidence): void {
  if (input.contentType === "learner-response") {
    invariant(
      input.exactContent === evidence.response,
      "EVIDENCE_RESPONSE_MISMATCH",
      "A learner-response entry must exactly match its linked evidence response.",
    );
  }

  const hasIndependentOutcome = input.outcomes.some(
    (outcome) => outcome === "independent-application" || outcome === "independent-explanation",
  );
  invariant(
    evidence.assistance === "none" || !hasIndependentOutcome,
    "OUTCOME_ASSISTANCE_MISMATCH",
    "Assisted evidence cannot support an independent instructional outcome.",
  );
  invariant(
    evidence.assistance !== "none" || !input.outcomes.includes("prompted-correctness"),
    "OUTCOME_ASSISTANCE_MISMATCH",
    "Unassisted evidence cannot be labeled as prompted correctness.",
  );
  const hasCorrectAssessment = evidence.assessment.factoring === "correct"
    || evidence.assessment.explanation === "correct";
  invariant(
    !input.outcomes.includes("prompted-correctness") || hasCorrectAssessment,
    "OUTCOME_ASSESSMENT_MISMATCH",
    "Prompted correctness requires at least one explicitly correct assessment component.",
  );
}

function applyLegacyAction(
  state: Checkpoint,
  ledger: CaptureLedger,
  action: Action,
  occurredAt: string,
): Checkpoint {
  invariant(
    action.type !== "hold" && action.type !== "descend",
    "HISTORY_INCOMPLETE_NAVIGATION",
    "An H1 ledger requires occurrence-aware hold or descend commands.",
  );
  const activeBefore = state.activeFrameId;
  const next = applyAction(state, action, occurredAt);
  switch (action.type) {
    case "pause":
      if (activeBefore !== null) updateOccurrenceStatus(ledger, activeBefore, "paused");
      break;
    case "resume":
      if (activeBefore !== null) updateOccurrenceStatus(ledger, activeBefore, "held");
      break;
    case "return":
      updateOccurrenceStatus(ledger, action.childFrameId, "returned");
      break;
    case "resolve":
      updateOccurrenceStatus(ledger, action.frameId, "resolved");
      break;
    case "record-evidence":
      break;
  }
  return next;
}

export function applyEventV2Operation(
  prior: Checkpoint,
  priorLedger: CaptureLedger,
  operation: EventV2Operation,
  metadata: EventMetadata,
): ReplayResult {
  const ledger = structuredClone(captureLedgerSchema.parse(priorLedger));
  let checkpoint: Checkpoint;

  switch (operation.type) {
    case "hold-occurrence":
    case "descend-occurrence": {
      addOccurrence(prior, ledger, operation.occurrence, operation, metadata);
      checkpoint = applyAction(prior, {
        type: operation.type === "hold-occurrence" ? "hold" : "descend",
        frame: operation.frame,
      }, metadata.occurredAt);
      break;
    }
    case "record-micro-loop-entry": {
      checkpoint = structuredClone(checkpointSchema.parse(prior));
      checkpoint.revision += 1;
      checkpoint = checkpointSchema.parse(checkpoint);
      addEntry(checkpoint, ledger, operation.entry, metadata);
      break;
    }
    case "record-evidence-and-micro-loop-entry": {
      invariant(operation.entry.phase === "verify", "INVALID_EVIDENCE_ENTRY_PHASE", "Evidence-linked entries must use the verify phase.");
      invariant(operation.entry.evidenceId === operation.evidence.id, "EVIDENCE_ENTRY_MISMATCH", "The entry evidenceId must match the evidence recorded atomically.");
      checkpoint = applyAction(prior, { type: "record-evidence", evidence: operation.evidence }, metadata.occurredAt);
      addEntry(checkpoint, ledger, operation.entry, metadata);
      break;
    }
    case "legacy-action": {
      checkpoint = applyLegacyAction(prior, ledger, operation.action, metadata.occurredAt);
      break;
    }
    default: {
      const neverOperation: never = operation;
      throw new AmanuensisError("UNKNOWN_HISTORY_OPERATION", `Unknown history operation: ${JSON.stringify(neverOperation)}`);
    }
  }

  return {
    checkpoint: checkpointSchema.parse(checkpoint),
    captureLedger: captureLedgerSchema.parse(ledger),
  };
}

export function replayLedger(events: readonly unknown[]): ReplayResult {
  let checkpoint = initialCheckpoint();
  let captureLedger = initialCaptureLedger();
  for (const raw of events) {
    const candidate = raw as { eventVersion?: unknown };
    invariant(
      candidate?.eventVersion === 1 || candidate?.eventVersion === 2,
      "UNKNOWN_EVENT_VERSION",
      `Cannot replay event version ${String(candidate?.eventVersion)}.`,
    );
    if (candidate.eventVersion === 1) {
      const event = eventSchema.parse(raw);
      invariant(event.revision === checkpoint.revision + 1, "EVENT_REVISION_GAP", `Expected event revision ${checkpoint.revision + 1}, received ${event.revision}.`);
      checkpoint = applyAction(checkpoint, event.action, event.occurredAt);
      invariant(checkpoint.revision === event.revision, "EVENT_REVISION_MISMATCH", "Replayed revision does not match the recorded event.");
      continue;
    }

    const event = eventV2Schema.parse(raw);
    invariant(event.revision === checkpoint.revision + 1, "EVENT_REVISION_GAP", `Expected event revision ${checkpoint.revision + 1}, received ${event.revision}.`);
    const next = applyEventV2Operation(checkpoint, captureLedger, event.operation, {
      eventId: event.eventId,
      revision: event.revision,
      occurredAt: event.occurredAt,
    });
    checkpoint = next.checkpoint;
    captureLedger = next.captureLedger;
    invariant(checkpoint.revision === event.revision, "EVENT_REVISION_MISMATCH", "Replayed revision does not match the recorded event.");
  }
  return { checkpoint, captureLedger };
}
