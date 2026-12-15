import type { PgDatabase } from "drizzle-orm/pg-core";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type * as schema from "@/db/schema";

/** A database or an open transaction: the journal writes through either. */
export type DbExecutor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export type AuditActorType = (typeof schema.auditActorType.enumValues)[number];
export type AuditSection = (typeof schema.auditSection.enumValues)[number];
export type AuditChannel = (typeof schema.auditChannel.enumValues)[number];
export type AuditRole = (typeof schema.userRole.enumValues)[number];

/**
 * Actions of docs/BACKEND.md §8.1. The column is text, so later tasks add
 * their own; keep this list as the shared vocabulary of the journal screen.
 */
export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "login"
  | "login_failed"
  | "logout"
  | "export"
  | "send_prepared"
  | "approve"
  | "reject"
  | "payment_received"
  | "webhook_received"
  | "job_run"
  | "ai_answer"
  | "ai_draft"
  | "backup"
  | "restore_test"
  | "audit_chain_check"
  | (string & {});

/**
 * Who acts and from where: the same for every entry of one request, job run
 * or webhook. Build it with `auditContextFromRequest` or `systemContext`.
 */
export interface AuditContext {
  actorType: AuditActorType;
  /** Person or agent uuid (users.id); null for the system, jobs and webhooks. */
  actorId?: string | null;
  actorRole?: AuditRole | null;
  channel: AuditChannel;
  requestId?: string | null;
  /** Client IP address; anything that is not a valid address is dropped. */
  ip?: string | null;
  userAgent?: string | null;
}

/** One journal entry, as service code writes it. Masking and the hash are the service's job. */
export interface AuditEventInput {
  section: AuditSection;
  action: AuditAction;
  entityType?: string | null;
  /** Text: a uuid, an order number, a setting key. */
  entityId?: string | number | null;
  /** One readable Russian sentence; phones and CPF/CNPJ in it are masked automatically. */
  summaryRu: string;
  /** Before/after (see `diffOf`); masked automatically, secrets removed. */
  diff?: unknown;
  /** Defaults to "ok". An error needs `errorCode`. */
  result?: "ok" | "error";
  errorCode?: string | null;
  /** Defaults to now. */
  occurredAt?: Date;
}

/** Collects the entries of one `withAudit` transaction. */
export interface AuditRecorder {
  record(event: AuditEventInput): void;
}
