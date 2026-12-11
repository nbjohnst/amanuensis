import type { TutorContext } from "../context.js";
import type { ProviderWireResponse, TutorProvider, TutorProposal } from "../provider.js";

function response(instructionalText: string, proposal: TutorProposal | null): ProviderWireResponse {
  return {
    instructionalText,
    proposedActionJson: proposal === null ? null : JSON.stringify(proposal),
  };
}

export class MockTutorProvider implements TutorProvider {
  public constructor(public readonly id: string = "mock-a") {}

  public async generate(context: TutorContext, learnerMessage: string): Promise<ProviderWireResponse> {
    const activePrompt = context.activeFrame?.prompt ?? "There is no active learning seam.";
    const ancestry = context.ancestors.map((frame) => frame.prompt).join(" → ") || "none";

    if (learnerMessage.length === 0) {
      return response(
        `Active prompt: ${activePrompt} Ancestors: ${ancestry}. Next action: ${context.nextAction ?? "none"}. No mastery is assumed.`,
        null,
      );
    }
    if (learnerMessage === "/resume") {
      return response(
        `Resume the recorded ${context.pause.modality ?? "current"} study at: ${context.nextAction ?? activePrompt}`,
        { type: "resume" },
      );
    }
    if (learnerMessage === "/teach") {
      const instructionalText = "Draw four groups, each containing −1. Combining those groups gives −4, so 4 × (−1) is negative.";
      return response(instructionalText, {
        type: "record-instruction",
        phase: "buttress",
        contentType: "explanation",
        exactContent: instructionalText,
        outcomes: [],
      });
    }

    return response(
      "Your response has been captured as an observed attempt. It does not by itself resolve or leave this seam.",
      {
        type: "record-evidence",
        itemVersion: "signed-multiplication-item-v1",
        rubricVersion: "signed-multiplication-rubric-v1",
        assessment: {
          factoring: "not-applicable",
          explanation: learnerMessage.includes("−4") || learnerMessage.includes("-4") ? "correct" : "incorrect",
          outcome: "non-qualifying",
        },
        outcomes: ["recognition"],
      },
    );
  }
}
