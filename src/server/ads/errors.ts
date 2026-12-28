import type { AdSyncErrorCode } from "@/features/marketing/ad-spend";

/**
 * A platform did not give its figures. The message is ours and holds at most
 * the platform's numeric codes: Meta repeats a malformed token in its own
 * message, so what a platform writes is never kept, stored or logged.
 */
export class AdsError extends Error {
  readonly code: AdSyncErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: AdSyncErrorCode, message: string) {
    super(message);
    this.name = "AdsError";
    this.code = code;
  }
}
