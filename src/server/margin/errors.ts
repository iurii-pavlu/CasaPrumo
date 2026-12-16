/** Errors of the margin engine on the server (B-19). */
export type MarginErrorCode = "ORDER_NOT_FOUND" | "SETTINGS_INVALID" | "PAY_MODEL_INVALID" | "NOT_ALLOWED";

export class MarginError extends Error {
  constructor(
    readonly code: MarginErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MarginError";
  }
}
