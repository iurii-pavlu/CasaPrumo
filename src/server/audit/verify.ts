/**
 * Nightly check of the journal's hash chain (docs/BACKEND.md §8.1): every row
 * must point at the hash of the row before it and carry the hash of its own
 * content. A changed, removed or inserted row breaks the chain from there on.
 *
 * `runAuditChainCheck` is the job body: the background worker (B-07) runs it
 * every night as `audit_chain_check`; it writes its result to the journal
 * and, on a break, the alert goes to the owner (Telegram from B-30/B-32).
 * Limits: the chain alone cannot show that the newest rows were cut off; the
 * daily journal file kept in backups (B-39) is the outside copy for that.
 */
import { asc, gt } from "drizzle-orm";
import { auditEvents } from "@/db/schema";
import { hashRow } from "./hash";
import { recordAuditEvent } from "./journal";
import type { AuditContext, DbExecutor } from "./types";

export type ChainBreak = "first_row_has_prev_hash" | "prev_hash_mismatch" | "hash_mismatch";

export type ChainCheck =
  | { ok: true; rows: number; headSeq: number | null; headHash: string | null }
  | { ok: false; rows: number; brokenAt: { seq: number; id: string; reason: ChainBreak } };

/** Reads the whole journal in `seq` order, in batches, and checks every link and hash. */
export async function verifyAuditChain(db: DbExecutor, batchSize = 1000): Promise<ChainCheck> {
  let rows = 0;
  let lastSeq = 0;
  let prevHash: string | null = null;
  for (;;) {
    const batch = await db
      .select({
        seq: auditEvents.seq,
        id: auditEvents.id,
        occurredAt: auditEvents.occurredAt,
        actorType: auditEvents.actorType,
        actorId: auditEvents.actorId,
        actorRole: auditEvents.actorRole,
        section: auditEvents.section,
        entityType: auditEvents.entityType,
        entityId: auditEvents.entityId,
        action: auditEvents.action,
        channel: auditEvents.channel,
        summaryRu: auditEvents.summaryRu,
        diff: auditEvents.diff,
        requestId: auditEvents.requestId,
        ip: auditEvents.ip,
        userAgent: auditEvents.userAgent,
        result: auditEvents.result,
        errorCode: auditEvents.errorCode,
        prevHash: auditEvents.prevHash,
        hash: auditEvents.hash,
      })
      .from(auditEvents)
      .where(gt(auditEvents.seq, lastSeq))
      .orderBy(asc(auditEvents.seq))
      .limit(batchSize);

    for (const row of batch) {
      const at = { seq: row.seq, id: row.id };
      if (rows === 0 && row.prevHash !== null)
        return { ok: false, rows, brokenAt: { ...at, reason: "first_row_has_prev_hash" } };
      if (rows > 0 && row.prevHash !== prevHash)
        return { ok: false, rows, brokenAt: { ...at, reason: "prev_hash_mismatch" } };
      if (hashRow(row.prevHash, row) !== row.hash)
        return { ok: false, rows, brokenAt: { ...at, reason: "hash_mismatch" } };
      prevHash = row.hash;
      lastSeq = row.seq;
      rows++;
    }
    if (batch.length < batchSize) break;
  }
  return { ok: true, rows, headSeq: rows > 0 ? lastSeq : null, headHash: prevHash };
}

const reasonRu: Record<ChainBreak, string> = {
  first_row_has_prev_hash: "у первой записи есть ссылка на предыдущую",
  prev_hash_mismatch: "запись не ссылается на предыдущую",
  hash_mismatch: "содержимое записи изменено",
};

/**
 * The nightly job: verifies the chain and journals the result
 * (`audit_chain_check`, section Reports). Returns the check so the worker can
 * alert the owner when `ok` is false.
 */
export async function runAuditChainCheck(db: DbExecutor, context: AuditContext): Promise<ChainCheck> {
  const check = await verifyAuditChain(db);
  if (check.ok) {
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "audit_chain_check",
      entityType: "audit_events",
      summaryRu: `Проверка журнала: цепочка цела, ${check.rows} записей`,
      diff: { after: { rows: check.rows, headSeq: check.headSeq, headHash: check.headHash } },
    });
  } else {
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "audit_chain_check",
      entityType: "audit_events",
      entityId: check.brokenAt.id,
      summaryRu: `Проверка журнала: цепочка нарушена на записи №${check.brokenAt.seq} — ${reasonRu[check.brokenAt.reason]}`,
      diff: { after: { rowsChecked: check.rows, brokenAt: check.brokenAt } },
      result: "error",
      errorCode: "AUDIT_CHAIN_BROKEN",
    });
  }
  return check;
}
