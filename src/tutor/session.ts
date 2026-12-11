import { randomUUID } from "node:crypto";
import { type CommandV2, type MicroLoopEntryInput } from "../history-schema.js";
import { type Command, type EvidenceInput, type Receipt } from "../schema.js";
import type { TutorContext } from "./context.js";
import {
  type AnyTutorCommand,
  type ApplyOptions,
  type TutorCommandBridge,
} from "./command-bridge.js";
import { TutorAdapterError, tutorInvariant } from "./errors.js";
import { parseProviderResponse, type TutorProposal, type TutorProvider } from "./provider.js";

export interface TutorPreviewOptions {
  assistance?: EvidenceInput["assistance"];
}

export interface TutorPreviewResult {
  providerId: string;
  contextBefore: TutorContext;
  instructionalText: string;
  proposal: TutorProposal | null;
  command: AnyTutorCommand | null;
}

export interface TutorExecutionResult {
  command: AnyTutorCommand;
  receipt: Receipt | null;
  contextAfter: TutorContext;
}

export type IdFactory = (kind: "command" | "entry" | "evidence" | "loop" | "attempt") => string;

function defaultIdFactory(kind: Parameters<IdFactory>[0]): string {
  return `tutor-${kind}:${randomUUID()}`;
}

function permitted(context: TutorContext, type: TutorProposal["type"]): boolean {
  const operation = type === "record-instruction"
    ? "record-instruction"
    : type === "record-evidence"
      ? "record-evidence"
      : "resume";
  return context.permittedImmediateOperations.some((item) => item.type === operation);
}

function loopMetadata(context: TutorContext, idFactory: IdFactory) {
  const prior = context.occurrenceHistory?.entries.at(-1);
  return {
    loopId: prior?.loopId ?? idFactory("loop"),
    parentLoopId: prior?.parentLoopId ?? null,
    attemptId: prior?.attemptId ?? idFactory("attempt"),
  };
}

function assertSignedMultiplicationAssessment(context: TutorContext, proposal: Extract<TutorProposal, { type: "record-evidence" }>): void {
  if (context.activeFrame?.prompt !== "Why is 4 × (−1) negative?") return;
  tutorInvariant(
    proposal.assessment.factoring === "not-applicable" && proposal.assessment.outcome === "non-qualifying",
    "UNAUTHORIZED_MASTERY_CLAIM",
    "Signed-multiplication evidence must remain non-qualifying with factoring marked not-applicable.",
  );
}

export class TutorSession {
  private pendingCommand: AnyTutorCommand | null = null;

  public constructor(
    private readonly bridge: TutorCommandBridge,
    private readonly provider: TutorProvider,
    private readonly idFactory: IdFactory = defaultIdFactory,
  ) {}

  private buildCommand(
    context: TutorContext,
    proposal: TutorProposal,
    instructionalText: string,
    learnerMessage: string,
    assistance: EvidenceInput["assistance"] | undefined,
  ): AnyTutorCommand {
    tutorInvariant(context.activeFrame !== null, "NO_ACTIVE_FRAME", "There is no active seam for tutoring.");
    tutorInvariant(permitted(context, proposal.type), "PROPOSAL_NOT_PERMITTED", "The proposed action is not permitted in the current state.");
    const commandId = this.idFactory("command");

    if (proposal.type === "resume") {
      return {
        commandVersion: 1,
        commandId,
        expectedRevision: context.revision,
        action: { type: "resume" },
      } satisfies Command;
    }

    if (proposal.type === "record-instruction") {
      tutorInvariant(context.occurrenceHistory !== null, "LEGACY_HISTORY_UNAVAILABLE", "A legacy frame cannot record H1 micro-loop history.");
      tutorInvariant(
        proposal.exactContent === instructionalText,
        "PROPOSAL_CONTENT_MISMATCH",
        "The recorded instructional content must exactly match the instruction shown to the learner.",
      );
      const loop = loopMetadata(context, this.idFactory);
      return {
        commandVersion: 2,
        commandId,
        expectedRevision: context.revision,
        action: {
          type: "record-micro-loop-entry",
          entry: {
            entryId: this.idFactory("entry"),
            occurrenceId: context.occurrenceHistory.occurrence.occurrenceId,
            ...loop,
            phase: proposal.phase,
            contentType: proposal.contentType,
            exactContent: proposal.exactContent,
            evidenceId: null,
            outcomes: proposal.outcomes,
            provenance: {
              provenanceVersion: 1,
              basis: "generated",
              sourceType: "tutor-model",
              sourceId: this.provider.id,
            },
          },
        },
      } satisfies CommandV2;
    }

    tutorInvariant(learnerMessage.length > 0, "EMPTY_LEARNER_RESPONSE", "Evidence requires an exact learner response.");
    tutorInvariant(assistance !== undefined, "ASSISTANCE_REQUIRED", "Evidence capture requires a trusted assistance level.");
    assertSignedMultiplicationAssessment(context, proposal);
    const evidence: EvidenceInput = {
      id: this.idFactory("evidence"),
      frameId: context.activeFrame.id,
      itemVersion: proposal.itemVersion,
      exactItem: context.activeFrame.prompt,
      response: learnerMessage,
      assistance,
      rubricVersion: proposal.rubricVersion,
      assessment: proposal.assessment,
    };
    if (context.occurrenceHistory === null) {
      return {
        commandVersion: 1,
        commandId,
        expectedRevision: context.revision,
        action: { type: "record-evidence", evidence },
      } satisfies Command;
    }

    const loop = loopMetadata(context, this.idFactory);
    const entry: MicroLoopEntryInput = {
      entryId: this.idFactory("entry"),
      occurrenceId: context.occurrenceHistory.occurrence.occurrenceId,
      ...loop,
      phase: "verify",
      contentType: "learner-response",
      exactContent: learnerMessage,
      evidenceId: evidence.id,
      outcomes: proposal.outcomes,
      provenance: {
        provenanceVersion: 1,
        basis: "observed",
        sourceType: "learner",
        sourceId: null,
      },
    };
    return {
      commandVersion: 2,
      commandId,
      expectedRevision: context.revision,
      action: { type: "record-evidence-and-micro-loop-entry", evidence, entry },
    } satisfies CommandV2;
  }

  public async preview(learnerMessage: string, options: TutorPreviewOptions = {}): Promise<TutorPreviewResult> {
    tutorInvariant(this.pendingCommand === null, "RETRY_REQUIRED", "Retry or discard the pending command before another turn.");
    const contextBefore = await this.bridge.loadContext();
    const providerOutput = await this.provider.generate(contextBefore, learnerMessage);
    const response = parseProviderResponse(providerOutput);
    if (response.proposal === null) {
      return {
        providerId: this.provider.id,
        contextBefore,
        instructionalText: response.instructionalText,
        proposal: response.proposal,
        command: null,
      };
    }

    const command = this.buildCommand(
      contextBefore,
      response.proposal,
      response.instructionalText,
      learnerMessage,
      options.assistance,
    );
    return {
      providerId: this.provider.id,
      contextBefore,
      instructionalText: response.instructionalText,
      proposal: response.proposal,
      command,
    };
  }

  public async executeExact(command: AnyTutorCommand, options: ApplyOptions = {}): Promise<TutorExecutionResult> {
    tutorInvariant(this.pendingCommand === null, "RETRY_REQUIRED", "Retry or discard the pending command before another command.");
    this.pendingCommand = command;
    try {
      const receipt = await this.bridge.apply(command, options);
      this.pendingCommand = null;
      const contextAfter = await this.bridge.loadContext();
      tutorInvariant(
        contextAfter.revision === receipt.revision,
        "RECEIPT_STATE_MISMATCH",
        "Reloaded authoritative state does not match the committed receipt.",
      );
      return {
        command,
        receipt,
        contextAfter,
      };
    } catch (error) {
      if (!(error instanceof TutorAdapterError && error.code === "CLI_UNCERTAIN")) this.pendingCommand = null;
      throw error;
    }
  }

  public async retryPending(): Promise<{ receipt: Receipt; contextAfter: TutorContext }> {
    const command = this.pendingCommand ?? await this.bridge.loadPendingCommand();
    tutorInvariant(command !== null, "NO_PENDING_COMMAND", "There is no uncertain command to retry.");
    const receipt = await this.bridge.apply(command);
    this.pendingCommand = null;
    const contextAfter = await this.bridge.loadContext();
    return { receipt, contextAfter };
  }
}
