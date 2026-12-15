import type { AuditRecorder, DbExecutor } from "@/server/audit";

/** A database or an open transaction (the audit service's `DbExecutor`, B-03). */
export type QuoteDb = DbExecutor;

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

/** Compile-time check that B-03's recorder fits where the quote service records. */
export type AuditRecorderFits = AuditRecorder extends QuoteAuditRecorder ? true : never;
const auditRecorderFits: AuditRecorderFits = true;
void auditRecorderFits;
