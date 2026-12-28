/**
 * Why an assistant gave no usable answer (C-25). Stored with the week's check and shown on the
 * screen, so a code never carries what a provider wrote.
 */
export type AiEngineErrorCode =
  /** The key is wrong, revoked or may not use this model or tool. */
  | "ACCESS_DENIED"
  /** No money or a spending limit at the provider. */
  | "BILLING"
  | "RATE_LIMITED"
  /** No answer, or the provider's own failure. */
  | "UNAVAILABLE"
  /** The provider knows no such model (any more). */
  | "MODEL_UNKNOWN"
  | "REQUEST_REFUSED"
  | "RESPONSE_INVALID"
  /** The answer was cut off: it may name us further on, so it is not counted as «not named». */
  | "INCOMPLETE"
  /** The assistant declined to answer. */
  | "DECLINED"
  /** The saved key cannot be decrypted. */
  | "KEY_UNREADABLE"
  | "INTERNAL";

/** The provider will not answer the next question either: asking on would only repeat the error. */
const FATAL: ReadonlySet<AiEngineErrorCode> = new Set([
  "ACCESS_DENIED",
  "BILLING",
  "MODEL_UNKNOWN",
  "REQUEST_REFUSED",
  "KEY_UNREADABLE",
  "INTERNAL",
]);

/** The message is ours: a provider may repeat the key or the question in its own. */
export class AiEngineError extends Error {
  readonly code: AiEngineErrorCode;
  /**
   * What the failed call cost: 0 when the provider refused it, null when it may have been billed
   * and nobody can tell how much (no answer arrived, or one that cannot be read).
   */
  readonly costUsdMicros: number | null;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: AiEngineErrorCode, message: string, costUsdMicros: number | null) {
    super(message);
    this.name = "AiEngineError";
    this.code = code;
    this.costUsdMicros = costUsdMicros;
  }

  get fatal(): boolean {
    return FATAL.has(this.code);
  }
}
