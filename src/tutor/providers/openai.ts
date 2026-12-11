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

export class OpenAiTutorProvider implements TutorProvider {
  public readonly id = "openai";

  public constructor(private readonly options: LiveProviderOptions) {}

  public async generate(context: TutorContext, learnerMessage: string): Promise<ProviderWireResponse> {
    validateLiveOptions("OpenAI", this.options);
    const raw = await postJson(
      "OpenAI",
      "https://api.openai.com/v1/responses",
      {
        Authorization: `Bearer ${this.options.apiKey}`,
        "Content-Type": "application/json",
      },
      {
        model: this.options.model,
        store: false,
        input: buildProviderPrompt(context, learnerMessage),
        text: {
          format: {
            type: "json_schema",
            name: "amanuensis_tutor_response",
            strict: true,
            schema: providerWireJsonSchema,
          },
        },
      },
      this.options,
    );

    const response = raw as { status?: unknown; output?: unknown } | null;
    if (response?.status !== "completed") {
      throw new TutorAdapterError("PROVIDER_INCOMPLETE", "OpenAI did not return a completed response.", true);
    }
    const output = Array.isArray(response.output) ? response.output : [];
    const texts: string[] = [];
    for (const item of output) {
      const message = item as { type?: unknown; content?: unknown } | null;
      if (message?.type !== "message" || !Array.isArray(message.content)) continue;
      for (const content of message.content) {
        const block = content as { type?: unknown; text?: unknown; refusal?: unknown } | null;
        if (block?.type === "refusal" || typeof block?.refusal === "string") {
          throw new TutorAdapterError("PROVIDER_REFUSAL", "OpenAI refused the tutoring request.");
        }
        if (block?.type === "output_text" && typeof block.text === "string") texts.push(block.text);
      }
    }
    if (texts.length !== 1) {
      throw new TutorAdapterError("PROVIDER_INVALID_RESPONSE", "OpenAI returned an unexpected number of text outputs.");
    }
    return parseProviderWireText(texts[0]!);
  }
}
