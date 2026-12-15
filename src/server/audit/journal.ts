/**
 * The activity journal service (docs/BACKEND.md §8.1, invariant 7 of §3).
 *
 * Every create/update/delete/send/approve/login/export writes its entry in the
 * SAME transaction as the change, through `withAudit`, so a change without its
 * entry (or an entry without its change) cannot be committed. Failures that
 * roll the change back (a refused login, an error) are written on their own
 * with `recordAuditEvent`.
 *
 * Each entry is masked (mask.ts) and chained: `hash = sha256(prev_hash + row)`
 * (hash.ts). Appends take a transaction-level advisory lock, so two requests
 * never chain onto the same previous row; the lock is held only from the
 * append to the commit, because `withAudit` appends after the work is done.
 * Use the default READ COMMITTED isolation: under REPEATABLE READ a waiting
 * transaction would read a stale last row, and the unique `prev_hash` index
 * would then refuse its commit rather than fork the chain.
 */
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import { auditEvents } from "@/db/schema";
import { hashRow, type HashedRow } from "./hash";
import { cutText, maskText, maskValue } from "./mask";
import type { AuditContext, AuditEventInput, AuditRecorder, DbExecutor } from "./types";

/** Key of the advisory lock that serialises appends to the chain (any fixed int8). */
export const AUDIT_CHAIN_LOCK = 4_242_031_215;

const USER_AGENT_MAX = 512;
const SUMMARY_MAX = 2000;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long an append waits for another one to commit before it gives up (and rolls back). */
const LOCK_TIMEOUT = "5s";
/** An entry may be dated at most this far from now (clock skew, a job that started earlier). */
const MAX_BACKDATE_MS = 7 * 24 * 3600 * 1000;
const MAX_AHEAD_MS = 5 * 60 * 1000;

export class AuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditError";
  }
}

/**
 * A valid IPv4/IPv6 address (an IPv4-mapped IPv6 address becomes IPv4), else
 * null. No ports, brackets or zone ids ("fe80::1%eth0"): PostgreSQL's inet
 * refuses them, which would fail the whole business transaction.
 */
export function cleanIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  let value = ip.trim();
  if (/[%[\]]/.test(value)) return null;
  if (value.toLowerCase().startsWith("::ffff:") && isIP(value.slice(7)) === 4) value = value.slice(7);
  return isIP(value) ? value : null;
}

function cleanOptional(text: string | null | undefined, max: number): string | null {
  if (text === null || text === undefined) return null;
  const clean = cutText(text, max);
  return clean.length > 0 ? clean : null;
}

function checkEvent(event: AuditEventInput): void {
  const result = event.result ?? "ok";
  if (!event.action) throw new AuditError("Audit event needs an action");
  if (!event.summaryRu?.trim()) throw new AuditError(`Audit event "${event.action}" needs summary_ru`);
  if ((result === "error") !== Boolean(event.errorCode))
    throw new AuditError(`Audit event "${event.action}": an error code goes with result "error" only`);
  if (event.occurredAt) {
    const at = event.occurredAt.getTime();
    const now = Date.now();
    if (Number.isNaN(at) || at < now - MAX_BACKDATE_MS || at > now + MAX_AHEAD_MS)
      throw new AuditError(`Audit event "${event.action}": occurredAt is invalid or too far from now`);
  }
  // diff is a JSON object or array: a bare string that looks like JSON would come
  // back from jsonb as something else, and the row would no longer match its hash.
  if (event.diff !== undefined && event.diff !== null && typeof event.diff !== "object")
    throw new AuditError(`Audit event "${event.action}": diff must be an object or an array`);
}

/**
 * Appends entries to the journal inside the caller's open transaction (`tx`).
 * Prefer `withAudit` or `recordAuditEvent`, which open the transaction for
 * you. Returns the stored rows' ids and hashes in order.
 */
export async function appendAuditEvents(
  tx: DbExecutor,
  context: AuditContext,
  events: readonly AuditEventInput[],
): Promise<{ id: string; seq: number; hash: string }[]> {
  if (events.length === 0) return [];
  events.forEach(checkEvent);

  // actor_id is a uuid (a person or an agent); jobs and the system have none.
  if (context.actorId && !UUID.test(context.actorId))
    throw new AuditError(`Audit context: actorId must be a uuid, got "${context.actorId}"`);
  const actorId = context.actorId ? context.actorId.toLowerCase() : null;
  const requestId = context.requestId && REQUEST_ID.test(context.requestId) ? context.requestId : null;
  const userAgent = cleanOptional(context.userAgent, USER_AGENT_MAX);
  const ip = cleanIp(context.ip);

  // READ COMMITTED only: under REPEATABLE READ or SERIALIZABLE the head read below
  // would be the snapshot's, not the last committed row. Wait for the lock at most
  // LOCK_TIMEOUT, then put the caller's lock_timeout back.
  const { rows: setup } = await tx.execute<{ isolation: string; previous: string }>(sql`
    select current_setting('transaction_isolation') as isolation,
           current_setting('lock_timeout') as previous,
           set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`);
  if (setup[0].isolation !== "read committed")
    throw new AuditError(`Audit entries need READ COMMITTED isolation, not ${setup[0].isolation}`);
  await tx.execute(sql`select pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK})`);
  await tx.execute(sql`select set_config('lock_timeout', ${setup[0].previous}, true)`);

  const stored: { id: string; seq: number; hash: string }[] = [];
  let prevHash: string | null | undefined;
  for (const event of events) {
    // Under the lock: the next seq, a new v7 id, the ip as PostgreSQL prints it (inet output,
    // which a SELECT returns; `::text` would add /32), and the chain head.
    const { rows } = await tx.execute<{
      seq: string;
      id: string;
      ip: string | null;
      head: string | null;
    }>(sql`
      select nextval('audit_events_seq_seq')::text as seq,
             uuid_generate_v7()::text as id,
             ${ip}::inet as ip,
             (select hash from audit_events order by seq desc limit 1) as head`);
    const next = rows[0];
    if (prevHash === undefined) prevHash = next.head;

    // JSON round trip: the hash covers exactly the value jsonb stores and returns.
    const masked = event.diff === undefined ? null : maskValue(event.diff);
    const diff = masked === null || masked === undefined ? null : JSON.parse(JSON.stringify(masked));
    const result = event.result ?? "ok";
    const row: HashedRow = {
      seq: Number(next.seq),
      id: next.id,
      // Milliseconds: what a JS Date carries and timestamptz returns unchanged.
      occurredAt: new Date((event.occurredAt ?? new Date()).getTime()),
      actorType: context.actorType,
      actorId,
      actorRole: context.actorRole ?? null,
      section: event.section,
      entityType: cleanOptional(event.entityType, 64),
      entityId: cleanOptional(
        event.entityId === undefined || event.entityId === null ? null : maskText(String(event.entityId)),
        128,
      ),
      action: cutText(event.action, 64),
      channel: context.channel,
      summaryRu: cutText(maskText(event.summaryRu.trim()), SUMMARY_MAX),
      diff,
      requestId,
      ip: next.ip,
      userAgent,
      result,
      errorCode: result === "error" ? cleanOptional(event.errorCode, 64) : null,
    };
    const hash = hashRow(prevHash, row);

    await tx.insert(auditEvents).values({
      seq: row.seq,
      id: row.id,
      occurredAt: row.occurredAt,
      actorType: context.actorType,
      actorId: row.actorId,
      actorRole: context.actorRole ?? null,
      section: event.section,
      entityType: row.entityType,
      entityId: row.entityId,
      action: row.action,
      channel: context.channel,
      summaryRu: row.summaryRu,
      diff: row.diff,
      requestId: row.requestId,
      ip: row.ip,
      userAgent: row.userAgent,
      result,
      errorCode: row.errorCode,
      prevHash,
      hash,
    });
    stored.push({ id: row.id, seq: row.seq, hash });
    prevHash = hash;
  }
  return stored;
}

/**
 * Runs `work` in one transaction and commits it together with the journal
 * entries it records through `audit.record(...)` (invariant 7). If `work`
 * throws, nothing is written, neither the change nor its entries. A `work`
 * that records no entry is refused: every write must be journalled, and a
 * read needs no `withAudit`.
 */
export async function withAudit<T>(
  db: DbExecutor,
  context: AuditContext,
  work: (tx: DbExecutor, audit: AuditRecorder) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const pending: AuditEventInput[] = [];
    let open = true;
    const recorder: AuditRecorder = {
      record(event) {
        if (!open) throw new AuditError("withAudit: record() was called after the work had finished");
        checkEvent(event);
        // Masked now: a snapshot of the diff, so later changes to the caller's objects don't leak in.
        pending.push({ ...event, diff: maskValue(event.diff), occurredAt: event.occurredAt ?? new Date() });
      },
    };
    let value: T;
    try {
      value = await work(tx, recorder);
    } finally {
      open = false;
    }
    if (pending.length === 0)
      throw new AuditError("withAudit: the work recorded no journal entry, so nothing was committed");
    await appendAuditEvents(tx, context, pending);
    return value;
  });
}

/**
 * Writes one entry in a transaction of its own: for events with no business
 * change to commit, or whose change was rolled back (a refused login, an
 * error, a webhook received, a job run).
 */
export async function recordAuditEvent(
  db: DbExecutor,
  context: AuditContext,
  event: AuditEventInput,
): Promise<{ id: string; seq: number; hash: string }> {
  const [stored] = await db.transaction((tx) => appendAuditEvents(tx, context, [event]));
  return stored;
}
