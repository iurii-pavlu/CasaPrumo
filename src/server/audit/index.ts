/**
 * Activity journal service (B-03, docs/BACKEND.md §8.1). Server code writes
 * the journal only through these functions; nothing writes `audit_events`
 * directly.
 */
export { auditContextFromRequest, systemContext, type AuditActor } from "./context";
export { diffOf, type AuditDiff } from "./diff";
export { auditedExport, type ExportFile, type ExportRequest } from "./export";
export { AuditError, appendAuditEvents, recordAuditEvent, withAudit } from "./journal";
export { maskDocument, maskPhone, maskPixKey, maskText, maskValue, REMOVED } from "./mask";
export { runAuditChainCheck, verifyAuditChain, type ChainBreak, type ChainCheck } from "./verify";
export type {
  AuditAction,
  AuditChannel,
  AuditContext,
  AuditEventInput,
  AuditRecorder,
  AuditSection,
  DbExecutor,
} from "./types";
