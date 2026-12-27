/** Errors of the installer's job actions (B-21a), with the HTTP status of each (BACKEND §6). */
export type JobFlowErrorCode =
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "JOB_NOT_FOUND"
  | "NOT_DUE_YET"
  | "OTHER_JOB_RUNNING"
  | "ALREADY_STARTED"
  | "NOT_STARTED"
  | "ALREADY_FINISHED"
  | "CHECKLIST_INCOMPLETE"
  | "PHOTOS_MISSING"
  | "TOO_MANY_PHOTOS"
  | "ORDER_CLOSED"
  | "ORDER_NOT_READY"
  | "AMOUNT_MISSING"
  | "UNCHANGED"
  | "PHOTO_CONSENT_DECLINED"
  | "SETTINGS_INVALID";

const statusOf: Record<JobFlowErrorCode, number> = {
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  // Another installer's job answers the same as no job: its existence is not theirs to know.
  JOB_NOT_FOUND: 404,
  NOT_DUE_YET: 409,
  OTHER_JOB_RUNNING: 409,
  ALREADY_STARTED: 409,
  NOT_STARTED: 409,
  ALREADY_FINISHED: 409,
  CHECKLIST_INCOMPLETE: 409,
  PHOTOS_MISSING: 409,
  TOO_MANY_PHOTOS: 409,
  ORDER_CLOSED: 409,
  ORDER_NOT_READY: 409,
  AMOUNT_MISSING: 409,
  // A checklist tap that changes nothing; the service answers it as a repeat, never as an error.
  UNCHANGED: 409,
  // The client said «no» to the office: only the owner or a manager changes that answer (C-03).
  PHOTO_CONSENT_DECLINED: 409,
  SETTINGS_INVALID: 500,
};

export class JobFlowError extends Error {
  readonly code: JobFlowErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;
  // No parameter properties: plain Node (seed, worker) strips types but does not transform them.
  constructor(code: JobFlowErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "JobFlowError";
    this.code = code;
    this.status = statusOf[code];
    this.details = details;
  }
}
