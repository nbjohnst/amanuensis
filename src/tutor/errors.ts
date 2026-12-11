export class TutorAdapterError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = "TutorAdapterError";
  }
}

export function tutorInvariant(
  condition: unknown,
  code: string,
  message: string,
): asserts condition {
  if (!condition) throw new TutorAdapterError(code, message);
}
