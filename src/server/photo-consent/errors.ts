/** Errors of the photo consent service and its gate (C-03). */
export type PhotoConsentErrorCode =
  | "FORBIDDEN"
  | "ORDER_NOT_FOUND"
  | "INVALID"
  /** The same answer, given the same way, is stored already. */
  | "UNCHANGED"
  /** The client said «no» to the office: the installer's phone cannot turn it into a «yes». */
  | "DECLINED_IN_OFFICE"
  | "PHOTO_NOT_FOUND"
  /** The client has not agreed (or nobody asked): the photo stays inside the panel. */
  | "NO_CONSENT";

export class PhotoConsentError extends Error {
  readonly code: PhotoConsentErrorCode;
  // No parameter properties: plain Node (seed, worker) strips types but does not transform them.
  constructor(code: PhotoConsentErrorCode, message: string) {
    super(message);
    this.name = "PhotoConsentError";
    this.code = code;
  }
}
