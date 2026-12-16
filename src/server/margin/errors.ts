/** Errors of the margin engine on the server (B-19). */
export type MarginErrorCode = "ORDER_NOT_FOUND" | "SETTINGS_INVALID" | "PAY_MODEL_INVALID" | "NOT_ALLOWED";

// No constructor parameter properties here: the worker runs this file with Node's type
// stripping (scripts/worker.mts), which refuses them (B-19b).
export class MarginError extends Error {
  readonly code: MarginErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: MarginErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "MarginError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
