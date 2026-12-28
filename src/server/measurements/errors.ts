/** Errors of the measurement services (C-06), with the HTTP status of each (BACKEND §6). */
export type MeasurementErrorCode =
  | "INVALID_INPUT"
  | "NOT_STARTED"
  | "ALREADY_FINISHED"
  | "SET_NOT_FOUND"
  | "FIELD_NOT_FOUND"
  | "UNKNOWN_FIELD"
  | "TOO_MANY_SETS"
  | "TOO_MANY_PHOTOS";

const statusOf: Record<MeasurementErrorCode, number> = {
  INVALID_INPUT: 400,
  // Measuring starts once the installer is at the client's («У клиента» = Start, B-21a).
  NOT_STARTED: 409,
  ALREADY_FINISHED: 409,
  // Another job's or another person's set answers the same as no set.
  SET_NOT_FOUND: 404,
  FIELD_NOT_FOUND: 404,
  UNKNOWN_FIELD: 409,
  TOO_MANY_SETS: 409,
  TOO_MANY_PHOTOS: 409,
};

export class MeasurementError extends Error {
  readonly code: MeasurementErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(code: MeasurementErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "MeasurementError";
    this.code = code;
    this.status = statusOf[code];
    this.details = details;
  }
}
