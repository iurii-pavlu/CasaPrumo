import type { QuoteEngineErrorCode } from "@/lib/quote-engine";

export type QuoteErrorCode =
  | QuoteEngineErrorCode
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "ORDER_NOT_FOUND"
  | "ORDER_CLOSED"
  | "QUOTE_NOT_FOUND"
  | "QUOTE_ALREADY_SENT"
  | "PRICE_STEP_REQUIRED"
  | "PRICE_STEP_NOT_ACTIVE"
  | "PRICE_STEP_NOT_ALLOWED"
  | "SERVICE_NOT_FOUND"
  | "SERVICE_INACTIVE"
  | "SETTINGS_INVALID"
  | "QUOTE_EMPTY"
  | "QUOTE_TOTALS_MISMATCH"
  | "FILE_STORAGE_OFF"
  | "PDF_FILE_MISSING"
  | "QUOTE_OUTDATED"
  | "QUOTE_MESSAGE_TOTAL"
  | "QUOTE_CHANGED"
  | "QUOTE_EXPIRED";

/** HTTP status of each code, for the route handlers (BACKEND §6 error shape). */
const statusOf: Record<QuoteErrorCode, number> = {
  INVALID_INPUT: 400,
  INVALID_QUANTITY: 400,
  TOO_MANY_ITEMS: 400,
  UNKNOWN_SERVICE: 400,
  INVALID_MODIFIERS: 400,
  // A stored price, fee or rule out of range is bad data, not the caller's fault.
  INVALID_AMOUNT: 500,
  QUOTE_TOO_LARGE: 400,
  INVALID_PRICE_STEP: 500,
  B2B_STEP_FOR_B2C: 400,
  FORBIDDEN: 403,
  ORDER_NOT_FOUND: 404,
  QUOTE_NOT_FOUND: 404,
  ORDER_CLOSED: 409,
  QUOTE_ALREADY_SENT: 409,
  PRICE_STEP_REQUIRED: 400,
  PRICE_STEP_NOT_ACTIVE: 409,
  PRICE_STEP_NOT_ALLOWED: 400,
  SERVICE_NOT_FOUND: 400,
  SERVICE_INACTIVE: 409,
  SETTINGS_INVALID: 500,
  // Quote PDF (B-16).
  QUOTE_EMPTY: 409,
  QUOTE_TOTALS_MISMATCH: 500,
  FILE_STORAGE_OFF: 503,
  PDF_FILE_MISSING: 500,
  // B-17a: the draft must be saved again at today's prices before it reaches the client.
  QUOTE_OUTDATED: 409,
  // B-17b: an edited client message must name the quote's total as saved.
  QUOTE_MESSAGE_TOTAL: 409,
  QUOTE_CHANGED: 409,
  QUOTE_EXPIRED: 409,
};

export class QuoteError extends Error {
  readonly code: QuoteErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;
  // No parameter properties: plain Node (seed, worker) strips types but does not transform them.
  constructor(code: QuoteErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "QuoteError";
    this.code = code;
    this.status = statusOf[code];
    this.details = details;
  }

  /** `{ error: { code, message, details } }` (BACKEND §6). */
  toBody() {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}
