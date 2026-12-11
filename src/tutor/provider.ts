import { z } from "zod";
import { instructionalOutcomeSchema } from "../history-schema.js";
import { assessmentSchema } from "../schema.js";
import type { TutorContext } from "./context.js";
import { TutorAdapterError } from "./errors.js";

const instructionProposalSchema = z.object({
  type: z.literal("record-instruction"),
  phase: z.enum(["identify", "decompose", "buttress", "reintegrate"]),
  contentType: z.enum(["explanation", "analogy", "exercise", "assessment", "uncertainty", "other"]),
  exactContent: z.string().min(1),
  outcomes: z.array(instructionalOutcomeSchema),
}).strict();

const evidenceProposalSchema = z.object({
  type: z.literal("record-evidence"),
  itemVersion: z.string().min(1),
  rubricVersion: z.string().min(1),
  assessment: assessmentSchema,
  outcomes: z.array(instructionalOutcomeSchema),
}).strict();

export const tutorProposalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("resume") }).strict(),
  instructionProposalSchema,
  evidenceProposalSchema,
]);

export const providerWireResponseSchema = z.object({
  instructionalText: z.string().min(1),
  proposedActionJson: z.string().min(1).nullable(),
}).strict();

export type TutorProposal = z.infer<typeof tutorProposalSchema>;
export type ProviderWireResponse = z.infer<typeof providerWireResponseSchema>;

export interface TutorProvider {
  readonly id: string;
  generate(context: TutorContext, learnerMessage: string): Promise<unknown>;
}

export interface TutorResponse {
  instructionalText: string;
  proposal: TutorProposal | null;
}

export const providerWireJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    instructionalText: {
      type: "string",
      description: "Instruction shown to the learner. Never claim a proposed action committed.",
    },
    proposedActionJson: {
      anyOf: [
        { type: "string" },
        { type: "null" },
      ],
      description: "A serialized semantic tutoring action proposal, or null for no mutation.",
    },
  },
  required: ["instructionalText", "proposedActionJson"],
} as const;

export function buildProviderPrompt(context: TutorContext, learnerMessage: string): string {
  return [
    "You are an instructional provider for Amanuensis.",
    "AUTHORITATIVE_CONTEXT is the only authority for persisted learning state.",
    "Do not invent occurrence history, evidence, authorization, resolution, mastery, or committed state.",
    "Return useful instruction for the exact active prompt and next action.",
    "A proposal is advisory. The learner and trusted host decide whether to submit it.",
    "Never propose resolve, return, descend, hold, or any direct command envelope.",
    "Allowed semantic proposal types are resume, record-instruction, and record-evidence, but only when listed in permittedImmediateOperations.",
    "For record-instruction, exactContent must exactly equal instructionalText.",
    "For record-evidence, the host supplies the active frame, exact item, learner response, assistance, IDs, and revision.",
    "Instructional outcomes are observations, not mastery. Use non-qualifying assessment when mastery is not established.",
    "For signed multiplication, assessment.factoring must be not-applicable and assessment.outcome must be non-qualifying.",
    "Return the wire JSON object only. proposedActionJson is either null or one serialized semantic proposal.",
    `AUTHORITATIVE_CONTEXT=${JSON.stringify(context)}`,
    `LEARNER_MESSAGE=${JSON.stringify(learnerMessage)}`,
  ].join("\n");
}

export function parseProviderResponse(raw: unknown): TutorResponse {
  const parsedWire = providerWireResponseSchema.safeParse(raw);
  if (!parsedWire.success) {
    throw new TutorAdapterError(
      "PROVIDER_INVALID_RESPONSE",
      "The provider response did not match the tutoring wire contract.",
    );
  }
  const wire = parsedWire.data;
  if (wire.proposedActionJson === null) {
    return { instructionalText: wire.instructionalText, proposal: null };
  }

  let proposal: unknown;
  try {
    proposal = JSON.parse(wire.proposedActionJson);
  } catch {
    throw new TutorAdapterError(
      "PROVIDER_INVALID_RESPONSE",
      "The provider returned proposedActionJson that is not valid JSON.",
    );
  }
  const type = (proposal as { type?: unknown } | null)?.type;
  if (type === "resolve" || type === "return" || type === "descend" || type === "hold") {
    throw new TutorAdapterError(
      type === "resolve" ? "UNAUTHORIZED_RESOLUTION" : "UNAUTHORIZED_NAVIGATION",
      `The tutoring provider is not authorized to propose ${String(type)}.`,
    );
  }
  const parsed = tutorProposalSchema.safeParse(proposal);
  if (!parsed.success) {
    throw new TutorAdapterError(
      "INVALID_PROVIDER_PROPOSAL",
      "The provider proposal does not match the permitted tutoring action contract.",
    );
  }
  return { instructionalText: wire.instructionalText, proposal: parsed.data };
}

export function parseProviderWireText(text: string): ProviderWireResponse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new TutorAdapterError("PROVIDER_INVALID_RESPONSE", "The provider returned invalid JSON output.");
  }
  const parsed = providerWireResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TutorAdapterError(
      "PROVIDER_INVALID_RESPONSE",
      "The provider JSON did not match the tutoring wire contract.",
    );
  }
  return parsed.data;
}
