import type { TutorContext } from "../context.js";
import {
  buildProviderPrompt,
  parseProviderWireText,
  providerWireJsonSchema,
  type ProviderWireResponse,
  type TutorProvider,
} from "../provider.js";
import { TutorAdapterError } from "../errors.js";
import { postJson, validateLiveOptions, type LiveProviderOptions } from "./http.js";

export class GeminiTutorProvider implements TutorProvider {
  public readonly id = "gemini";

  public constructor(private readonly options: LiveProviderOptions) {}

  public async generate(context: TutorContext, learnerMessage: string): Promise<ProviderWireResponse> {
    validateLiveOptions("Gemini", this.options);
    const raw = await postJson(
      "Gemini",
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      {
        "x-goog-api-key": this.options.apiKey,
        "Content-Type": "application/json",
      },
      {
        model: this.options.model,
        store: false,
        input: buildProviderPrompt(context, learnerMessage),
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: providerWireJsonSchema,
        },
      },
      this.options,
    );

    const response = raw as { status?: unknown; steps?: unknown } | null;
    if (response?.status !== "completed") {
      throw new TutorAdapterError("PROVIDER_INCOMPLETE", "Gemini did not return a completed interaction.", true);
    }
    const steps = Array.isArray(response.steps) ? response.steps : [];
    const texts: string[] = [];
    for (const item of steps) {
      const step = item as { type?: unknown; content?: unknown } | null;
      if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
      for (const content of step.content) {
        const block = content as { type?: unknown; text?: unknown } | null;
        if (block?.type === "text" && typeof block.text === "string") texts.push(block.text);
      }
    }
    if (texts.length !== 1) {
      throw new TutorAdapterError("PROVIDER_INVALID_RESPONSE", "Gemini returned an unexpected number of text outputs.");
    }
    return parseProviderWireText(texts[0]!);
  }
}
