import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type * as schema from "@/db/schema";

/**
 * A database or an open transaction. Same type as `DbExecutor` of the audit
 * service (B-03, `src/server/audit/types.ts`); kept here so the quote service
 * does not wait for it.
 */
export type QuoteDb = PgDatabase<NodePgQueryResultHKT, typeof schema>;

/** One journal entry the quote service records (a subset of B-03's `AuditEventInput`). */
export interface QuoteAuditEvent {
  section: "orders";
  action: "create" | "update";
  entityType: "quote";
  entityId: string;
  summaryRu: string;
  diff: { before: unknown; after: unknown };
}

/**
 * Where the service records its journal entry: B-03's `AuditRecorder`, which
 * `withAudit(db, context, (tx, audit) => saveQuoteDraft(tx, audit, …))` hands
 * over, fits this shape. The entry is written in the same transaction as the
 * quote (BACKEND §1, invariant 7).
 */
export interface QuoteAuditRecorder {
  record(event: QuoteAuditEvent): void;
}
