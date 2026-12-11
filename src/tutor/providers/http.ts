import { TutorAdapterError } from "../errors.js";

export type FetchFunction = (input: string, init: RequestInit) => Promise<Response>;

export interface LiveProviderOptions {
  apiKey: string;
  model: string;
  live: boolean;
  fetchFunction?: FetchFunction;
  timeoutMs?: number;
}

export function validateLiveOptions(provider: string, options: LiveProviderOptions): void {
  if (!options.live) {
    throw new TutorAdapterError(
      "PROVIDER_DISABLED",
      `${provider} calls require explicit live-provider enablement.`,
    );
  }
  if (options.apiKey.length === 0) {
    throw new TutorAdapterError("PROVIDER_CONFIG", `${provider} API credentials are not configured.`);
  }
  if (options.model.length === 0) {
    throw new TutorAdapterError("PROVIDER_CONFIG", `${provider} model configuration is required.`);
  }
}

export async function postJson(
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  options: LiveProviderOptions,
): Promise<unknown> {
  const fetchFunction: FetchFunction = options.fetchFunction
    ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 60_000;
  let response: Response;
  try {
    response = await fetchFunction(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError" || name === "TimeoutError") {
      throw new TutorAdapterError("PROVIDER_TIMEOUT", `${provider} did not respond before the timeout.`, true);
    }
    throw new TutorAdapterError("PROVIDER_NETWORK", `${provider} could not be reached.`, true);
  }

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    throw new TutorAdapterError(
      "PROVIDER_HTTP",
      `${provider} returned HTTP ${response.status}.`,
      retryable,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new TutorAdapterError("PROVIDER_INVALID_RESPONSE", `${provider} returned non-JSON output.`);
  }
}
