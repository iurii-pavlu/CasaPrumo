export type PixErrorCode =
  | "INVALID_INPUT"
  | "TXID_INVALID"
  | "TXID_CONFLICT"
  | "CHARGE_NOT_FOUND"
  | "E2E_ID_INVALID"
  | "WEBHOOK_UNAUTHORIZED"
  | "WEBHOOK_INVALID"
  | "PROVIDER_AUTH_FAILED"
  | "PROVIDER_REJECTED"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_RESPONSE_INVALID"
  | "CONFIG_INVALID";

/** HTTP status a route handler answers with (BACKEND §6 error shape). */
const statusOf: Record<PixErrorCode, number> = {
  INVALID_INPUT: 400,
  TXID_INVALID: 400,
  TXID_CONFLICT: 409,
  CHARGE_NOT_FOUND: 404,
  E2E_ID_INVALID: 400,
  WEBHOOK_UNAUTHORIZED: 401,
  WEBHOOK_INVALID: 400,
  // The bank's side failed: the caller may retry later (the job retries, B-07).
  PROVIDER_AUTH_FAILED: 502,
  PROVIDER_REJECTED: 502,
  PROVIDER_UNAVAILABLE: 503,
  PROVIDER_RESPONSE_INVALID: 502,
  CONFIG_INVALID: 500,
};

/** Codes worth retrying: the bank was down or answered 5xx/429, nothing was refused for good. */
const retryable = new Set<PixErrorCode>(["PROVIDER_UNAVAILABLE"]);

/**
 * Error of the Pix layer. Messages and details never carry secrets, tokens,
 * certificate contents or the bank's raw response body (it may echo them).
 */
export class PixError extends Error {
  readonly code: PixErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details: Record<string, unknown>;
  // No parameter properties: plain Node (worker) strips types but does not transform them.
  constructor(code: PixErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "PixError";
    this.code = code;
    this.status = statusOf[code];
    this.retryable = retryable.has(code);
    this.details = details;
  }

  /**
   * `{ error: { code, message, details } }` (BACKEND §6) for the API caller.
   * Details of a server-side error (5xx: configuration paths, the bank's
   * answer) stay out of it; they are for the server log only.
   */
  toBody() {
    const details = this.status >= 500 ? {} : this.details;
    return { error: { code: this.code, message: this.message, details } };
  }
}
