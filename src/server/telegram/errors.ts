export type TelegramErrorCode =
  // Configuration
  | "CONFIG_INVALID"
  | "TOKEN_INVALID"
  | "NOT_CONFIGURED"
  // Telegram's answers
  | "UNAUTHORIZED"
  | "CHAT_UNAVAILABLE"
  | "RATE_LIMITED"
  | "BAD_REQUEST"
  | "TELEGRAM_UNAVAILABLE"
  | "NETWORK"
  | "POLLING_CONFLICT"
  // Service
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "USER_NOT_FOUND"
  | "RECIPIENT_NOT_FOUND"
  | "NO_RECIPIENTS";

const statusOf: Record<TelegramErrorCode, number> = {
  CONFIG_INVALID: 500,
  TOKEN_INVALID: 400,
  NOT_CONFIGURED: 409,
  UNAUTHORIZED: 502,
  CHAT_UNAVAILABLE: 502,
  RATE_LIMITED: 503,
  BAD_REQUEST: 502,
  TELEGRAM_UNAVAILABLE: 503,
  NETWORK: 503,
  POLLING_CONFLICT: 409,
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  USER_NOT_FOUND: 404,
  RECIPIENT_NOT_FOUND: 404,
  NO_RECIPIENTS: 409,
};

/** Never carries the bot token: messages and details are safe for the log and the journal. */
export class TelegramError extends Error {
  readonly code: TelegramErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;
  // No parameter properties: plain Node (worker) strips types but does not transform them.
  constructor(code: TelegramErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "TelegramError";
    this.code = code;
    this.status = statusOf[code];
    this.details = details;
  }

  /** `{ error: { code, message, details } }` (BACKEND §6); 5xx details stay in the log. */
  toBody() {
    return {
      error: { code: this.code, message: this.message, details: this.status >= 500 ? {} : this.details },
    };
  }
}
