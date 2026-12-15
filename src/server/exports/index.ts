/**
 * The one export service (B-06a): every file the app hands out (CSV, JSON,
 * PDF…) is built here, so none leaves without its `export` line in the
 * journal (docs/BACKEND.md §8.1, invariant 7). With the database the file is
 * read through the same transaction as the journal entry (`auditedExport`);
 * with the demo set there is no journal, the file is built from the demo
 * repositories alone.
 */
import { company } from "@/demo/company";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf } from "@/server/access/rows";
import { auditContextFromRequest, type AuditActor } from "@/server/audit/context";
import { auditedExport, type ExportFile, type ExportRequest } from "@/server/audit/export";
import { appDb, dataSource, type Repositories } from "@/server/repositories";
import { dbRepositories } from "@/server/repositories/db";
import { localDate } from "@/server/repositories/db/shared";
import { demoRepositories } from "@/server/repositories/demo";

export type { ExportFile, ExportRequest } from "@/server/audit/export";

/** Thrown by a producer when the thing to export does not exist (the route answers 404). */
export class ExportNotFound extends Error {
  constructor(what: string) {
    super(`Nothing to export: ${what}`);
    this.name = "ExportNotFound";
  }
}

/** The request behind an export: who asks, from which browser. */
export interface ExportCaller {
  headers: Headers;
  actor: AuditActor;
}

/**
 * Today's date for file names and `exportedAt`: the demo set's fixed day, or
 * the real day in São Paulo with the database.
 */
export function exportDay(now: Date = new Date()): string {
  return dataSource() === "demo" ? company.today : localDate(now);
}

/**
 * Builds a file with `produce` and journals it. `produce` reads only through
 * the repositories it is given (inside the journal's transaction with the
 * database), so what is downloaded is what was journalled.
 */
export async function runExport<T>(
  request: ExportRequest,
  caller: ExportCaller,
  produce: (repositories: Repositories) => Promise<ExportFile<T>>,
): Promise<ExportFile<T>> {
  if (dataSource() === "demo") return produce(demoRepositories);
  // The file holds only the rows the person may read (B-11): the scope of who asks.
  const { actorId, actorRole } = caller.actor;
  if (!actorId || !actorRole) throw new AccessDenied(401);
  const scope = rowScopeOf({ role: actorRole, personId: actorId });
  const db = await appDb();
  const context = auditContextFromRequest(caller.headers, caller.actor);
  return auditedExport(db, context, request, (tx) => produce(dbRepositories(tx, scope)));
}
