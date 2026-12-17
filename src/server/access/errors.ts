/**
 * Refused by `authorize` (B-10) or by a repository section the person's rows
 * never reach (B-11): 401 when signed out, 403 when the role may not. Its own
 * module, so the repositories can throw it without loading the request gates.
 */
export class AccessDenied extends Error {
  // A field, not a constructor parameter property: the worker loads this module with Node's
  // type stripping (scripts/worker.mts), which refuses those.
  readonly status: 401 | 403;

  constructor(status: 401 | 403) {
    super(status === 401 ? "Not signed in" : "Not allowed");
    this.name = "AccessDenied";
    this.status = status;
  }
}
