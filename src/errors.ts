export class AmanuensisError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AmanuensisError";
  }
}

export function invariant(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new AmanuensisError(code, message);
}
