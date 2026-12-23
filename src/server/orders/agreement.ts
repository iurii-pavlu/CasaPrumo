/**
 * «Клиент согласился» on the server (B1a; money-path review B-47, finding B1;
 * docs/BACKEND.md §4.4 «Agreement»): the owner or a manager fixes what the
 * client agreed to, so a real order reaches the visit, Finish and the Pix.
 * The form's rules are shared with the screen in
 * `src/features/orders/agreement-form.ts`.
 *
 * Four services, each one transaction inside the caller's `withAudit`, a
 * journal entry for every write (invariant 7). The person is checked again
 * (an active owner or manager); the writes then run as the server (`system`
 * row scope), as the pipeline moves do (B-14).
 *
 * - `agreeOrder`: the agreed amount (`orders.final_amount_cents`; the sent
 *   quote's total by default, another amount needs a reason), the installers
 *   (`order_installers`, shares adding up to 100 %) and the visit (one `jobs`
 *   row for the first installer, the lead; `orders.scheduled_at`). The order
 *   goes to `job_scheduled`. Taken from «Новая заявка», «Смета отправлена»,
 *   «Выезд назначен» or «Монтаж в графике» while it has no amount and no
 *   visit; once agreed, the three services below change it.
 * - `changeAgreedAmount`: until Finish (the order still `job_scheduled`, no
 *   visit finished), with a reason, never below the money already confirmed.
 * - `rescheduleVisit` and `changeTeam`: while the visit has not started.
 *
 * Locks: the order row first for the amount services (as the moves, the
 * payments and Finish's second step). The visit services lock the visit
 * first and then the order, in the order the phone's Start and Finish take
 * them (B-21a), so they never deadlock with an installer's tap.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  amountError,
  parseAgreement,
  parseTeam,
  parseVisit,
  reasonError,
  shareLabel,
  visitLabel,
  type AgreementDraft,
  type AgreementErrors,
  type ParsedTeamMember,
  type TeamMemberDraft,
} from "@/features/orders/agreement-form";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { cancelPendingFollowUps } from "@/server/follow-ups/service";
import { recordOrderStep } from "@/server/metrics/events";
import { orderNumber } from "@/server/repositories/db/shared";

export type AgreementErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  | "STALE"
  | "NOT_ALLOWED"
  | "ALREADY_AGREED"
  | "NOT_AGREED"
  | "QUOTE_CHANGED"
  | "INSTALLER_UNAVAILABLE"
  | "HAS_VISIT"
  | "NO_VISIT"
  | "SEVERAL_VISITS"
  | "JOB_STARTED"
  | "JOB_FINISHED"
  | "BELOW_PAID"
  | "UNCHANGED"
  | "OWNER_ONLY";

/** The step cannot be taken as asked; nothing was written. */
export class AgreementError extends Error {
  readonly code: AgreementErrorCode;
  readonly errors: AgreementErrors;
  /** For INSTALLER_UNAVAILABLE: the people who cannot take the visit. */
  readonly userIds: string[];
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(
    code: AgreementErrorCode,
    message: string,
    errors: AgreementErrors = {},
    userIds: string[] = [],
  ) {
    super(message);
    this.name = "AgreementError";
    this.code = code;
    this.errors = errors;
    this.userIds = userIds;
  }
}

export interface AgreedOrder {
  orderNumber: string;
  orderId: string;
  status: (typeof schema.orderStatus.enumValues)[number];
  amountCents: number;
  jobId: string;
  visitAt: Date;
  team: ParsedTeamMember[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where «Клиент согласился» may be taken from. */
const AGREEABLE: ReadonlySet<string> = new Set([
  "new_lead",
  "quote_sent",
  "visit_scheduled",
  "job_scheduled",
]);

/** «#0142» → 142, or null. */
function orderNumberOf(label: string): number | null {
  const m = /^#?(\d{1,7})$/.exec(typeof label === "string" ? label.trim() : "");
  return m ? Number(m[1]) : null;
}

/** Checks the person (an active owner or manager), then works as the server. */
async function checkActor(tx: DbExecutor, actorId: string): Promise<"owner" | "manager"> {
  if (!UUID.test(actorId)) throw new AgreementError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new AgreementError("FORBIDDEN", "Only an active owner or manager records an agreement");
  await setRowScope(tx, systemScope);
  return actor.role;
}

type OrderRow = Pick<
  typeof schema.orders.$inferSelect,
  "id" | "number" | "status" | "finalAmountCents" | "scheduledAt"
>;

const orderColumns = {
  id: schema.orders.id,
  number: schema.orders.number,
  status: schema.orders.status,
  finalAmountCents: schema.orders.finalAmountCents,
  scheduledAt: schema.orders.scheduledAt,
};

async function lockOrder(tx: DbExecutor, label: string): Promise<OrderRow> {
  const number = orderNumberOf(label);
  const [order] =
    number === null
      ? []
      : await tx
          .select(orderColumns)
          .from(schema.orders)
          .where(and(eq(schema.orders.number, number), isNull(schema.orders.deletedAt)))
          .for("update");
  if (!order) throw new AgreementError("NOT_FOUND", "No such order");
  return order;
}

const confirmedCents = async (tx: DbExecutor, orderId: string) => {
  const [sums] = await tx
    .select({ confirmed: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)` })
    .from(schema.payments)
    .where(and(eq(schema.payments.orderId, orderId), eq(schema.payments.status, "confirmed")));
  return Number(sums!.confirmed);
};

/** The people of a team with their names; refuses anyone who cannot take a visit. */
async function checkPeople(tx: DbExecutor, team: ParsedTeamMember[]): Promise<Map<string, string>> {
  const ids = team.map((m) => m.userId);
  const found = await tx
    .select({
      id: schema.users.id,
      name: schema.users.name,
      role: schema.users.role,
      status: schema.users.status,
    })
    .from(schema.users)
    .where(inArray(schema.users.id, ids));
  const ok = new Map(
    found
      .filter((u) => u.status === "active" && (u.role === "installer" || u.role === "owner"))
      .map((u) => [u.id, u.name] as const),
  );
  const missing = ids.filter((id) => !ok.has(id));
  if (missing.length > 0)
    throw new AgreementError(
      "INSTALLER_UNAVAILABLE",
      "Only active installers (or the owner) take a visit",
      { team: "share" },
      missing,
    );
  return ok;
}

const teamText = (team: ParsedTeamMember[], names: Map<string, string>) =>
  team.map((m) => `${names.get(m.userId) ?? "?"} (${shareLabel(m.shareBp)})`).join(", ");

/** The order's installers now, the lead (the open visit's installer) first. */
async function currentTeam(tx: DbExecutor, orderId: string, leadId: string | null) {
  const rows = await tx
    .select({
      userId: schema.orderInstallers.userId,
      shareBp: schema.orderInstallers.shareBp,
      name: schema.users.name,
    })
    .from(schema.orderInstallers)
    .innerJoin(schema.users, eq(schema.users.id, schema.orderInstallers.userId))
    .where(eq(schema.orderInstallers.orderId, orderId))
    .orderBy(desc(schema.orderInstallers.shareBp), asc(schema.users.name));
  const team = rows.map((r) => ({ userId: r.userId, shareBp: r.shareBp }));
  if (leadId) team.sort((a, b) => Number(b.userId === leadId) - Number(a.userId === leadId));
  return { team, names: new Map(rows.map((r) => [r.userId, r.name] as const)) };
}

/** Writes the team: new shares, the visit moved to the lead, the people who left removed. */
async function writeTeam(
  tx: DbExecutor,
  orderId: string,
  jobId: string | null,
  team: ParsedTeamMember[],
  now: Date,
): Promise<void> {
  for (const m of team)
    await tx
      .insert(schema.orderInstallers)
      .values({ orderId, userId: m.userId, shareBp: m.shareBp })
      .onConflictDoUpdate({
        target: [schema.orderInstallers.orderId, schema.orderInstallers.userId],
        set: { shareBp: m.shareBp, updatedAt: now },
      });
  if (jobId)
    await tx
      .update(schema.jobs)
      .set({ installerId: team[0]!.userId, updatedAt: now })
      .where(eq(schema.jobs.id, jobId));
  // The shares are checked at commit (a deferred trigger, migration 0004), so the order of the
  // writes does not matter; a person still named on another visit of the order stays.
  await tx.delete(schema.orderInstallers).where(
    and(
      eq(schema.orderInstallers.orderId, orderId),
      notInArray(
        schema.orderInstallers.userId,
        team.map((m) => m.userId),
      ),
      sql`not exists (select 1 from jobs j where j.order_id = ${schema.orderInstallers.orderId} and j.installer_id = ${schema.orderInstallers.userId})`,
    ),
  );
}

export interface AgreeRequest {
  /** «#0142». */
  orderNumber: string;
  draft: AgreementDraft;
}

/** «Клиент согласился»: the amount, the installers and the visit, in the caller's `withAudit`. */
export async function agreeOrder(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: AgreeRequest,
  now: Date = new Date(),
): Promise<AgreedOrder> {
  const role = await checkActor(tx, actorId);
  const order = await lockOrder(tx, request.orderNumber);
  const label = orderNumber(order.number);
  if (!AGREEABLE.has(order.status))
    throw new AgreementError("NOT_ALLOWED", `Order ${label} is ${order.status}`);
  if (order.finalAmountCents !== null)
    throw new AgreementError("ALREADY_AGREED", `Order ${label} has its amount already`);
  const [visit] = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.orderId, order.id), isNull(schema.jobs.deletedAt)))
    .limit(1);
  if (visit) throw new AgreementError("HAS_VISIT", `Order ${label} has a visit already`);

  // The newest sent quote is the default amount; the screen names the one it showed.
  const [quote] = await tx
    .select({ id: schema.quotes.id, totalCents: schema.quotes.totalCents, response: schema.quotes.response })
    .from(schema.quotes)
    .where(
      and(
        eq(schema.quotes.orderId, order.id),
        isNotNull(schema.quotes.sentAt),
        isNull(schema.quotes.deletedAt),
      ),
    )
    .orderBy(desc(schema.quotes.sentAt), desc(schema.quotes.id))
    .limit(1);
  if ((quote?.id ?? null) !== (request.draft.quoteId ?? null))
    throw new AgreementError("QUOTE_CHANGED", `Order ${label}: the sent quote is not the one shown`);

  // The owner's decision of 22/12/2026: a manager agrees at the sent quote's total only; any other
  // amount (or an order with no sent quote) is the owner's, and a changed scope gets a new quote.
  if (role !== "owner" && (quote === undefined || request.draft.amountCents !== quote.totalCents))
    throw new AgreementError(
      "OWNER_ONLY",
      `Order ${label}: only the owner agrees at another amount than the quote`,
    );
  const parsed = parseAgreement(request.draft, quote?.totalCents ?? null, now);
  if (!parsed.ok) throw new AgreementError("INVALID", "The agreement does not parse", parsed.errors);
  const { amountCents, amountReason, team, visit: when } = parsed.value;
  const names = await checkPeople(tx, team);
  const confirmed = await confirmedCents(tx, order.id);
  if (amountCents < confirmed)
    throw new AgreementError("BELOW_PAID", `Order ${label} holds ${confirmed} centavos already`);

  // Installers left on an order that was never agreed (by hand, an old import) give way to this team.
  await writeTeam(tx, order.id, null, team, now);
  const [job] = await tx
    .insert(schema.jobs)
    .values({
      orderId: order.id,
      installerId: team[0]!.userId,
      scheduledAt: when.at,
      plannedMinutes: when.plannedMinutes,
    })
    .returning({ id: schema.jobs.id });
  await tx
    .update(schema.orders)
    .set({
      status: "job_scheduled",
      finalAmountCents: amountCents,
      scheduledAt: when.at,
      updatedAt: now,
    })
    .where(eq(schema.orders.id, order.id));

  // The client accepted the sent quote, at its total or at the amount agreed with a reason (the
  // amount itself is on the order): the price test and the funnel count it (BACKEND §11.1).
  if (quote)
    await tx
      .update(schema.quotes)
      .set({ response: "accepted", respondedAt: now, refusalReason: null, updatedAt: now })
      .where(eq(schema.quotes.id, quote.id));
  if (order.status === "quote_sent") await cancelPendingFollowUps(tx, audit, order, "клиент согласился", now);
  await recordOrderStep(tx, order.id, "quote_accepted", now);

  const people = teamText(team, names);
  const quoteNote =
    quote === undefined
      ? `без отправленной сметы. Причина: ${amountReason}`
      : amountReason === null
        ? "по смете"
        : `вместо ${formatMoney(quote.totalCents)} по смете. Причина: ${amountReason}`;
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${label}: клиент согласился на ${formatMoney(amountCents)} ${quoteNote}. Мастера: ${people}`,
    diff: {
      before: {
        status: order.status,
        finalAmountCents: null,
        scheduledAt: order.scheduledAt?.toISOString() ?? null,
      },
      after: {
        status: "job_scheduled",
        finalAmountCents: amountCents,
        quoteId: quote?.id ?? null,
        quoteTotalCents: quote?.totalCents ?? null,
        ...(quote && { quoteResponse: { before: quote.response, after: "accepted" } }),
        ...(amountReason !== null && { amountReason }),
        team,
        scheduledAt: when.at.toISOString(),
      },
    },
  });
  audit.record({
    section: "orders",
    action: "create",
    entityType: "job",
    entityId: job!.id,
    summaryRu: `Выезд по заказу ${label}: ${visitLabel(when.at)}, мастер ${names.get(team[0]!.userId)}`,
    diff: {
      after: {
        orderId: order.id,
        installerId: team[0]!.userId,
        scheduledAt: when.at.toISOString(),
        plannedMinutes: when.plannedMinutes,
      },
    },
  });
  return {
    orderNumber: label,
    orderId: order.id,
    status: "job_scheduled",
    amountCents,
    jobId: job!.id,
    visitAt: when.at,
    team,
  };
}

export interface AmountChangeRequest {
  orderNumber: string;
  /** The agreed amount the screen showed. */
  expectedCents: number;
  amountCents: number;
  reason: string;
}

/** Changes an agreed amount until Finish, with a reason, in the caller's `withAudit`. */
export async function changeAgreedAmount(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: AmountChangeRequest,
  now: Date = new Date(),
): Promise<{ orderNumber: string; amountCents: number }> {
  const role = await checkActor(tx, actorId);
  // The agreed amount after the agreement is the owner's alone (owner's decision of 22/12/2026).
  if (role !== "owner") throw new AgreementError("OWNER_ONLY", "Only the owner changes an agreed amount");
  const errors: AgreementErrors = {};
  const amount = amountError(request.amountCents);
  if (amount) errors.amount = amount;
  const reason = reasonError(request.reason);
  if (reason) errors.amountReason = reason;
  if (Object.keys(errors).length > 0)
    throw new AgreementError("INVALID", "The change does not parse", errors);

  const order = await lockOrder(tx, request.orderNumber);
  const label = orderNumber(order.number);
  if (order.finalAmountCents === null)
    throw new AgreementError("NOT_AGREED", `Order ${label} has no amount yet`);
  if (order.status !== "job_scheduled")
    throw new AgreementError("NOT_ALLOWED", `Order ${label} is ${order.status}: the work is finished`);
  if (order.finalAmountCents !== request.expectedCents)
    throw new AgreementError("STALE", `Order ${label}: the amount is ${order.finalAmountCents} now`);
  const [finished] = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.orderId, order.id),
        isNull(schema.jobs.deletedAt),
        isNotNull(schema.jobs.finishedAt),
      ),
    )
    .limit(1);
  if (finished) throw new AgreementError("JOB_FINISHED", `Order ${label} has a finished visit`);
  if (request.amountCents === order.finalAmountCents)
    throw new AgreementError("UNCHANGED", `Order ${label}: the amount is the same`);
  const confirmed = await confirmedCents(tx, order.id);
  if (request.amountCents < confirmed)
    throw new AgreementError("BELOW_PAID", `Order ${label} holds ${confirmed} centavos already`);

  const text = request.reason.trim();
  await tx
    .update(schema.orders)
    .set({ finalAmountCents: request.amountCents, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${label}: сумма ${formatMoney(order.finalAmountCents)} → ${formatMoney(request.amountCents)}. Причина: ${text}`,
    diff: {
      before: { finalAmountCents: order.finalAmountCents },
      after: { finalAmountCents: request.amountCents, reason: text, confirmedCents: confirmed },
    },
  });
  return { orderNumber: label, amountCents: request.amountCents };
}

type JobRow = Pick<
  typeof schema.jobs.$inferSelect,
  "id" | "installerId" | "scheduledAt" | "plannedMinutes" | "startedAt" | "finishedAt"
>;

/**
 * Locks the order's one open visit, then the order (the phone's order of
 * locks), and checks it can still change: not started, the order agreed and
 * still waiting for the work.
 */
async function lockOpenVisit(tx: DbExecutor, label: string): Promise<{ order: OrderRow; job: JobRow }> {
  const number = orderNumberOf(label);
  const [found] =
    number === null
      ? []
      : await tx
          .select({ id: schema.orders.id })
          .from(schema.orders)
          .where(and(eq(schema.orders.number, number), isNull(schema.orders.deletedAt)));
  if (!found) throw new AgreementError("NOT_FOUND", "No such order");
  const open = await tx
    .select({
      id: schema.jobs.id,
      installerId: schema.jobs.installerId,
      scheduledAt: schema.jobs.scheduledAt,
      plannedMinutes: schema.jobs.plannedMinutes,
      startedAt: schema.jobs.startedAt,
      finishedAt: schema.jobs.finishedAt,
    })
    .from(schema.jobs)
    .where(
      and(eq(schema.jobs.orderId, found.id), isNull(schema.jobs.deletedAt), isNull(schema.jobs.finishedAt)),
    )
    .orderBy(asc(schema.jobs.id))
    .for("update");
  const [order] = await tx
    .select(orderColumns)
    .from(schema.orders)
    .where(eq(schema.orders.id, found.id))
    .for("update");
  if (!order) throw new AgreementError("NOT_FOUND", "No such order");
  const name = orderNumber(order.number);
  if (order.finalAmountCents === null)
    throw new AgreementError("NOT_AGREED", `Order ${name} has no amount yet`);
  if (order.status !== "job_scheduled")
    throw new AgreementError("NOT_ALLOWED", `Order ${name} is ${order.status}`);
  // A Finish committed while this transaction waited for the visit's lock leaves it finished.
  const live = open.filter((j) => j.finishedAt === null);
  if (live.length === 0) throw new AgreementError("NO_VISIT", `Order ${name} has no open visit`);
  if (live.length > 1)
    throw new AgreementError("SEVERAL_VISITS", `Order ${name} has ${live.length} open visits`);
  const job = live[0]!;
  if (job.startedAt) throw new AgreementError("JOB_STARTED", `The visit of order ${name} has started`);
  return { order, job };
}

export interface RescheduleRequest {
  orderNumber: string;
  /** The visit's time the screen showed (ISO), or null when it showed none. */
  expectedAt: string | null;
  visitDate: string;
  visitTime: string;
  /** Kept as it is when left out. */
  plannedMinutes?: number | null;
}

/** «Перенести»: a new day and time for the visit while it has not started. */
export async function rescheduleVisit(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: RescheduleRequest,
  now: Date = new Date(),
): Promise<{ orderNumber: string; jobId: string; visitAt: Date }> {
  await checkActor(tx, actorId);
  const parsed = parseVisit(request, now);
  if (!parsed.ok) throw new AgreementError("INVALID", "The visit does not parse", parsed.errors);
  const { order, job } = await lockOpenVisit(tx, request.orderNumber);
  const label = orderNumber(order.number);
  const shown = request.expectedAt === null ? null : new Date(request.expectedAt).getTime();
  if ((job.scheduledAt?.getTime() ?? null) !== shown)
    throw new AgreementError("STALE", `The visit of order ${label} was moved already`);
  const planned = request.plannedMinutes === undefined ? job.plannedMinutes : parsed.value.plannedMinutes;
  const at = parsed.value.at;
  if (job.scheduledAt?.getTime() === at.getTime() && planned === job.plannedMinutes)
    throw new AgreementError("UNCHANGED", `The visit of order ${label} is at that time already`);

  await tx
    .update(schema.jobs)
    .set({ scheduledAt: at, plannedMinutes: planned, updatedAt: now })
    .where(eq(schema.jobs.id, job.id));
  await tx
    .update(schema.orders)
    .set({ scheduledAt: at, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "job",
    entityId: job.id,
    summaryRu: `Выезд по заказу ${label} перенесён: ${job.scheduledAt ? visitLabel(job.scheduledAt) : "без времени"} → ${visitLabel(at)}`,
    diff: {
      before: { scheduledAt: job.scheduledAt?.toISOString() ?? null, plannedMinutes: job.plannedMinutes },
      after: { scheduledAt: at.toISOString(), plannedMinutes: planned },
    },
  });
  return { orderNumber: label, jobId: job.id, visitAt: at };
}

export interface TeamChangeRequest {
  orderNumber: string;
  /** The team the screen showed, the lead first. */
  expected: TeamMemberDraft[];
  team: TeamMemberDraft[];
}

const sameTeam = (a: readonly ParsedTeamMember[], b: readonly ParsedTeamMember[]) =>
  a.length === b.length &&
  a[0]?.userId === b[0]?.userId &&
  a.every((m) => b.some((n) => n.userId === m.userId && n.shareBp === m.shareBp));

/** «Сменить мастера»: other installers or shares while the visit has not started. */
export async function changeTeam(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: TeamChangeRequest,
  now: Date = new Date(),
): Promise<{ orderNumber: string; jobId: string; team: ParsedTeamMember[] }> {
  await checkActor(tx, actorId);
  const parsed = parseTeam(request.team);
  if (!parsed.ok) throw new AgreementError("INVALID", "The team does not parse", { team: parsed.error });
  const team = parsed.value;
  const { order, job } = await lockOpenVisit(tx, request.orderNumber);
  const label = orderNumber(order.number);
  const before = await currentTeam(tx, order.id, job.installerId);
  const shown = (request.expected ?? []).map((m) => ({
    userId: String(m.userId).toLowerCase(),
    shareBp: m.shareBp,
  }));
  if (!sameTeam(before.team, shown))
    throw new AgreementError("STALE", `The installers of order ${label} changed`);
  if (sameTeam(before.team, team))
    throw new AgreementError("UNCHANGED", `Order ${label}: the same installers`);
  const names = await checkPeople(tx, team);

  await writeTeam(tx, order.id, job.id, team, now);
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${label}: мастера ${teamText(before.team, before.names)} → ${teamText(team, names)}`,
    diff: {
      before: { team: before.team, visitInstallerId: job.installerId },
      after: { team, visitInstallerId: team[0]!.userId },
    },
  });
  return { orderNumber: label, jobId: job.id, team };
}
