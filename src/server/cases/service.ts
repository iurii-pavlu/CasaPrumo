/**
 * Complaints and warranty cases (B-20, docs/BACKEND.md §4.11): Orders →
 * Кейсы on the database. The forms' rules are shared with the screen in
 * `src/features/orders/case-form.ts`.
 *
 * Each call runs inside the caller's `withAudit` transaction and writes one
 * journal entry per change (invariant 7). The person is checked again (an
 * active owner or manager: they write cases, row security agrees) and the
 * transaction takes their row scope.
 *
 * - Open: on an order whose work was done (waiting for its money, partly paid
 *   or paid); one open case per order and type, so a double tap opens one.
 *   The answer time is now + the hours of `cases.rules` (complaint 24 h,
 *   warranty 72 h by default) in force at that moment, without the closed days
 *   of the order's city (C-02); a stored value that does not parse stops the
 *   open (`SETTINGS_INVALID`).
 * - «Написать в WhatsApp»: the screen opens the prepared wa.me message (the
 *   app sends nothing); the server journals it (`send_prepared`) and moves an
 *   open case to `in_progress`, the overdue mark then goes.
 * - Close: with a resolution (3–1000 characters).
 * - Answer and close name the version the screen showed (`updated_at`); a case
 *   changed meanwhile is `STALE`, a closed one `ALREADY_RESOLVED`.
 * - The journal never quotes the client's words (they may hold names): the
 *   case is named by its order, type and deadline.
 */
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { CaseType } from "@/demo/cases";
import {
  CASE_RULES_KEY,
  defaultCaseRules,
  parseCaseRules,
  parseOpenCase,
  parseResolution,
  slaHoursOf,
  type CaseErrors,
  type OpenCaseDraft,
} from "@/features/orders/case-form";
import { deadlineSkippingClosedDays } from "@/lib/working-time";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderHasClient } from "@/server/clients/live";
import { loadWorkCalendar, WorkCalendarError } from "@/server/calendar";
import { settingAt } from "@/server/quotes/rules";
import { localInstant, orderNumber } from "@/server/repositories/db/shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CaseErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "NOT_ELIGIBLE"
  | "ALREADY_OPEN"
  | "ALREADY_RESOLVED"
  | "STALE"
  | "INVALID"
  | "SETTINGS_INVALID";

/** The change was refused; nothing was written. */
export class CaseError extends Error {
  readonly code: CaseErrorCode;
  readonly errors: CaseErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: CaseErrorCode, message: string, errors: CaseErrors = {}) {
    super(message);
    this.name = "CaseError";
    this.code = code;
    this.errors = errors;
  }
}

export interface SavedCase {
  id: string;
  /** `updated_at`, for the next change. */
  version: string;
  status: "open" | "in_progress" | "resolved";
  /** Set by `openCase`: the answer-by time (ISO, São Paulo offset) and the person responsible. */
  slaDueAt?: string;
  ownerId?: string;
}

/** Orders whose work was done: a complaint or a warranty claim can follow. */
const ELIGIBLE = ["awaiting_payment", "partially_paid", "paid"] as const;

const TYPE_RU: Record<CaseType, string> = { complaint: "жалоба", warranty: "гарантия" };

const versionOf = (row: { updatedAt: Date }) => row.updatedAt.toISOString();
/** Always moves the version on, even within the same millisecond. */
const nextVersion = (row: { updatedAt: Date }, at: Date) =>
  at.getTime() > row.updatedAt.getTime() ? at : new Date(row.updatedAt.getTime() + 1);

/** dd.mm hh:mm, São Paulo. */
const shortLocal = (at: Date) => {
  const s = localInstant(at);
  return `${s.slice(8, 10)}.${s.slice(5, 7)} ${s.slice(11, 16)}`;
};

/** The active owner or manager, with their row scope set on `tx`. */
async function assertCaseWriter(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new CaseError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new CaseError("FORBIDDEN", "Only an active owner or manager writes cases");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));
}

/** «#0142» → 142, or null. */
function orderNumberOf(label: string): number | null {
  const m = /^#?(\d{1,7})$/.exec(label.trim());
  return m ? Number(m[1]) : null;
}

export async function loadCaseRules(tx: DbExecutor, at: Date) {
  const value = await settingAt(tx, CASE_RULES_KEY, at);
  if (value === undefined) return defaultCaseRules;
  const rules = parseCaseRules(value);
  if (!rules) throw new CaseError("SETTINGS_INVALID", `Setting "${CASE_RULES_KEY}" is not valid`);
  return rules;
}

/** When the client is answered at the latest: `hours` from `now`, closed days of `city` not counted. */
async function answerBy(tx: DbExecutor, city: string, hours: number, now: Date): Promise<Date> {
  try {
    return deadlineSkippingClosedDays(now, hours, await loadWorkCalendar(tx, city, now));
  } catch (error) {
    if (error instanceof WorkCalendarError) throw new CaseError("SETTINGS_INVALID", error.message);
    throw error;
  }
}

/** Opens a case on the order `orderNumber` («#0142»). */
export async function openCase(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { orderNumber: string; draft: OpenCaseDraft },
  now: Date = new Date(),
): Promise<SavedCase> {
  await assertCaseWriter(tx, actorId);
  const parsed = parseOpenCase(request.draft);
  if (!parsed.ok) throw new CaseError("INVALID", "The form does not parse", parsed.errors);
  const { type, description } = parsed.value;

  const number = orderNumberOf(request.orderNumber);
  const [order] =
    number === null
      ? []
      : await tx
          .select({
            id: schema.orders.id,
            number: schema.orders.number,
            status: schema.orders.status,
            city: schema.cities.slug,
          })
          .from(schema.orders)
          .innerJoin(schema.cities, eq(schema.cities.id, schema.orders.cityId))
          .where(and(eq(schema.orders.number, number), isNull(schema.orders.deletedAt)))
          .for("update", { of: schema.orders });
  // A case is about a client: an erased one (LGPD) has no more of them.
  if (!order || !(await orderHasClient(tx, order.id)))
    throw new CaseError("NOT_FOUND", "No such order, or its client was erased");
  const label = orderNumber(order.number);
  if (!(ELIGIBLE as readonly string[]).includes(order.status))
    throw new CaseError("NOT_ELIGIBLE", `Order ${label} has no finished work (${order.status})`);

  // The order row is locked: two taps on «Открыть кейс» open one case.
  const [open] = await tx
    .select({ id: schema.cases.id })
    .from(schema.cases)
    .where(
      and(
        eq(schema.cases.orderId, order.id),
        eq(schema.cases.type, type),
        ne(schema.cases.status, "resolved"),
        isNull(schema.cases.deletedAt),
      ),
    );
  if (open) throw new CaseError("ALREADY_OPEN", `Order ${label} already has an open ${type} case`);

  const hours = slaHoursOf(await loadCaseRules(tx, now), type);
  const slaDueAt = await answerBy(tx, order.city, hours, now);
  const [saved] = await tx
    .insert(schema.cases)
    .values({
      orderId: order.id,
      type,
      status: "open",
      openedAt: now,
      slaDueAt,
      ownerId: actorId,
      description,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  audit.record({
    section: "orders",
    action: "create",
    entityType: "case",
    entityId: saved!.id,
    summaryRu: `Открыт кейс по заказу ${label}: ${TYPE_RU[type]}, ответить до ${shortLocal(slaDueAt)}`,
    diff: { after: { orderId: order.id, type, hours, slaDueAt: slaDueAt.toISOString(), ownerId: actorId } },
  });
  return {
    id: saved!.id,
    version: versionOf(saved!),
    status: "open",
    slaDueAt: localInstant(slaDueAt),
    ownerId: actorId,
  };
}

/** The case, locked, checked against the version the screen showed. */
async function lockedCase(tx: DbExecutor, caseId: string, version: string) {
  if (!UUID.test(caseId)) throw new CaseError("NOT_FOUND", "No such case");
  const [row] = await tx
    .select({ case: schema.cases, number: schema.orders.number })
    .from(schema.cases)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.cases.orderId))
    .where(and(eq(schema.cases.id, caseId), isNull(schema.cases.deletedAt)))
    .for("update", { of: schema.cases });
  if (!row) throw new CaseError("NOT_FOUND", "No such case");
  if (row.case.status === "resolved") throw new CaseError("ALREADY_RESOLVED", "The case is closed");
  if (versionOf(row.case) !== version) throw new CaseError("STALE", "The case changed meanwhile");
  return { row: row.case, label: orderNumber(row.number) };
}

/** «Написать в WhatsApp»: journals the prepared message; an open case moves to in progress. */
export async function answerCase(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { caseId: string; version: string },
  now: Date = new Date(),
): Promise<SavedCase> {
  await assertCaseWriter(tx, actorId);
  const { row, label } = await lockedCase(tx, request.caseId, request.version);
  const [saved] = await tx
    .update(schema.cases)
    .set({ status: "in_progress", updatedAt: nextVersion(row, now) })
    .where(eq(schema.cases.id, row.id))
    .returning();
  audit.record({
    section: "orders",
    action: "send_prepared",
    entityType: "case",
    entityId: row.id,
    summaryRu: `Подготовлено сообщение клиенту в WhatsApp по кейсу заказа ${label} (${TYPE_RU[row.type]})${
      row.status === "open" ? ", кейс в работе" : ""
    }`,
    diff: { before: { status: row.status }, after: { status: "in_progress" } },
  });
  return { id: row.id, version: versionOf(saved!), status: "in_progress" };
}

/** Closes the case with its resolution. */
export async function resolveCase(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { caseId: string; version: string; resolution: string },
  now: Date = new Date(),
): Promise<SavedCase> {
  await assertCaseWriter(tx, actorId);
  const parsed = parseResolution(request.resolution);
  if (!parsed.ok) throw new CaseError("INVALID", "The resolution does not parse", parsed.errors);
  const { row, label } = await lockedCase(tx, request.caseId, request.version);
  const resolvedAt = nextVersion(row, now);
  const [saved] = await tx
    .update(schema.cases)
    .set({ status: "resolved", resolution: parsed.value, resolvedAt, updatedAt: resolvedAt })
    .where(eq(schema.cases.id, row.id))
    .returning();
  const overdue = row.status === "open" && row.slaDueAt.getTime() < resolvedAt.getTime();
  audit.record({
    section: "orders",
    action: "update",
    entityType: "case",
    entityId: row.id,
    summaryRu: `Кейс по заказу ${label} закрыт (${TYPE_RU[row.type]})${overdue ? ", после срока ответа" : ""}`,
    diff: {
      before: { status: row.status },
      after: { status: "resolved", resolvedAt: resolvedAt.toISOString(), overdue },
    },
  });
  return { id: row.id, version: versionOf(saved!), status: "resolved" };
}

export interface CaseJournalEvent {
  caseId: string;
  at: Date;
  kind: "opened" | "answered" | "resolved";
  hours?: number;
}

/** The timeline of the cases, from their journal entries, oldest first. */
export async function caseJournal(db: DbExecutor, caseIds: readonly string[]): Promise<CaseJournalEvent[]> {
  if (caseIds.length === 0) return [];
  const rows = await db
    .select({
      entityId: schema.auditEvents.entityId,
      action: schema.auditEvents.action,
      occurredAt: schema.auditEvents.occurredAt,
      diff: schema.auditEvents.diff,
    })
    .from(schema.auditEvents)
    .where(and(eq(schema.auditEvents.entityType, "case"), inArray(schema.auditEvents.entityId, [...caseIds])))
    .orderBy(schema.auditEvents.seq);
  return rows.flatMap((r): CaseJournalEvent[] => {
    const after = (r.diff as { after?: { status?: unknown; hours?: unknown } } | null)?.after;
    const base = { caseId: r.entityId!, at: r.occurredAt };
    if (r.action === "create")
      return [
        { ...base, kind: "opened" as const, ...(typeof after?.hours === "number" && { hours: after.hours }) },
      ];
    if (r.action === "send_prepared") return [{ ...base, kind: "answered" as const }];
    if (r.action === "update" && after?.status === "resolved")
      return [{ ...base, kind: "resolved" as const }];
    return [];
  });
}
