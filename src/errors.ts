export const EXIT = { ok: 0, usage: 1, itemsFailed: 2, unreachable: 3, refused: 4, interrupted: 130 } as const;

/** An expected failure: printed as a plain message, with its own exit code. */
export class InhouseError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number = EXIT.usage) {
    super(message);
    this.exitCode = exitCode;
  }
}

export class UnreachableError extends InhouseError {
  constructor(message: string) {
    super(message, EXIT.unreachable);
  }
}
