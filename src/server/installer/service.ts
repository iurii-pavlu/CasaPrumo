/**
 * The installer's job actions on the phone (B-21a, docs/BACKEND.md §4.4):
 * Start, the checklist, a photo after the work and Finish. ADR 0011: an
 * installer writes no table directly; these services check the person (active,
 * installer or owner, the job's own installer), take the times from the server
 * clock, then write as `system` with the journal entry in the same transaction
 * (invariant 7).
 *
 * Finish is the only place an order leaves `job_scheduled` because work was
 * done: to `awaiting_payment`, or `partially_paid` / `paid` when the owner
 * recorded an advance. It never touches money: no charge, payment or payout is
 * written here. B-23 creates the Pix charge for the `billing` that Finish returns, in
 * the same transaction (one active charge per order, txid from the order id):
 * that is the hook, and there is no other.
 */
import { and, eq, isNotNull, isNull, max, ne, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { ChecklistItemId } from "@/demo/types";
import { JOB_CHECKLIST, type JobProgress } from "@/features/installer/job-flow";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext, AuditRecorder, DbExecutor } from "@/server/audit/types";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { JobFlowError } from "./errors";
import { loadJobRules } from "./rules";

export type JobCommand =
  | { type: "start" }
  | { type: "finish" }
  | { type: "check"; item: ChecklistItemId; checked: boolean }
  | { type: "photo" };

/** What Finish did to the order: it now waits for this amount (B-23 charges it). */
export interface Billing {
  orderId: string;
  orderNumber: string;
  /** Still to pay: the order's final amount less the payments already confirmed (an advance). */
  amountCents: number;
  /** The order's final amount. */
  totalCents: number;
}

export interface JobActionResult {
  job: JobProgress & { id: string };
  /**
   * Set only by the Finish that moved the order out of `job_scheduled` with money
   * still due (`awaiting_payment` or `partially_paid`); null on a repeat.
   */
  billing: Billing | null;
  /** A repeated tap: the job was already in the asked state, nothing was written. */
  repeated: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Order statuses in which the work itself may be done (a second visit of a paid order too). */
const WORKABLE: ReadonlySet<string> = new Set([
  "job_scheduled",
  "awaiting_payment",
  "partially_paid",
  "paid",
]);

/** Most photos counted on one job: a stuck button must not count forever. */
const MAX_PHOTOS = 50;

export const jobCommandInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start") }).strict(),
  z.object({ type: z.literal("finish") }).strict(),
  z
    .object({
      type: z.literal("check"),
      item: z.enum(JOB_CHECKLIST as [ChecklistItemId, ...ChecklistItemId[]]),
      checked: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal("photo") }).strict(),
]);

type JobRow = typeof schema.jobs.$inferSelect;
type OrderRow = typeof schema.orders.$inferSelect;

interface Locked {
  actorName: string;
  job: JobRow;
  order: OrderRow;
}

const checkedOf = (job: JobRow): ChecklistItemId[] =>
  JOB_CHECKLIST.filter((i) => Array.isArray(job.checklist) && (job.checklist as unknown[]).includes(i));

/** The phone's view of a job (BACKEND §4.4): ready → running → waits for the Pix → paid. */
export function progressOf(
  job: Pick<JobRow, "id" | "startedAt" | "finishedAt" | "checklist" | "photosAfter">,
  order: Pick<OrderRow, "status" | "paidAt">,
): JobProgress & { id: string } {
  const status: JobProgress["status"] = job.finishedAt
    ? order.status === "paid"
      ? "paid"
      : "awaitingPayment"
    : job.startedAt
      ? "running"
      : "ready";
  return {
    id: job.id,
    status,
    required: [...JOB_CHECKLIST],
    checked: checkedOf(job as JobRow),
    photosAfter: job.photosAfter,
    ...(job.startedAt && { startedAt: job.startedAt.toISOString() }),
    ...(job.finishedAt && { finishedAt: job.finishedAt.toISOString() }),
    ...(status === "paid" && order.paidAt && { paidAt: order.paidAt.toISOString() }),
  };
}

/**
 * Checks the person, then locks their job and its order for the rest of the
 * transaction, which from here on writes as `system` (ADR 0011). Another
 * person's job answers JOB_NOT_FOUND, as a job that does not exist.
 */
async function lockOwnJob(tx: DbExecutor, actorId: string, jobId: string): Promise<Locked> {
  if (!UUID.test(actorId)) throw new JobFlowError("FORBIDDEN", "Unknown person");
  if (!UUID.test(jobId)) throw new JobFlowError("JOB_NOT_FOUND", "No such job");
  const [actor] = await tx
    .select({ name: schema.users.name, role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  // The role and status come from the database, never from the caller; deactivated = no access at once (§7).
  if (!actor || actor.status !== "active" || (actor.role !== "installer" && actor.role !== "owner"))
    throw new JobFlowError("FORBIDDEN", "Only an active installer (or the owner) works jobs on the phone");

  await setRowScope(tx, systemScope);
  const [job] = await tx
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.id, jobId), isNull(schema.jobs.deletedAt)))
    .for("update");
  if (!job || job.installerId !== actorId) throw new JobFlowError("JOB_NOT_FOUND", "No such job");
  // The order is locked too: two installers finishing one order are checked one after the other.
  const [order] = await tx
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, job.orderId))
    .for("update");
  if (!order || order.deletedAt || order.status === "lost")
    throw new JobFlowError("ORDER_CLOSED", "The order of this job is closed");
  return { actorName: actor.name, job, order };
}

function assertWorkable(order: OrderRow): void {
  if (!WORKABLE.has(order.status))
    throw new JobFlowError("ORDER_NOT_READY", "The order is not scheduled for the job yet", {
      status: order.status,
    });
}

async function start(tx: DbExecutor, audit: AuditRecorder, { actorName, job, order }: Locked, now: Date) {
  if (job.startedAt) throw new JobFlowError("ALREADY_STARTED", "The job was started already");
  assertWorkable(order);
  // A job of a later day starts on its day; one of an earlier day can still be started late.
  if (job.scheduledAt && localDate(job.scheduledAt) > localDate(now))
    throw new JobFlowError("NOT_DUE_YET", "The job is planned for a later day", {
      date: localDate(job.scheduledAt),
    });
  // One start at a time per installer: two phones starting two jobs at once cannot both pass the check.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`job_start:${job.installerId}`}))`);
  const [running] = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.installerId, job.installerId),
        ne(schema.jobs.id, job.id),
        isNull(schema.jobs.deletedAt),
        isNotNull(schema.jobs.startedAt),
        isNull(schema.jobs.finishedAt),
      ),
    )
    .limit(1);
  if (running) throw new JobFlowError("OTHER_JOB_RUNNING", "Finish the job in progress first");

  const [updated] = await tx
    .update(schema.jobs)
    .set({ startedAt: now })
    .where(eq(schema.jobs.id, job.id))
    .returning();
  const label = orderNumber(order.number);
  audit.record({
    section: "jobs",
    action: "job_start",
    entityType: "job",
    entityId: job.id,
    summaryRu: `${actorName} начал(а) монтаж по заказу ${label}`,
    diff: { before: { startedAt: null }, after: { startedAt: now.toISOString() } },
  });
  return updated;
}

async function check(
  tx: DbExecutor,
  audit: AuditRecorder,
  { actorName, job, order }: Locked,
  item: ChecklistItemId,
  checked: boolean,
) {
  if (job.finishedAt)
    throw new JobFlowError("ALREADY_FINISHED", "A finished job's checklist does not change");
  const before = checkedOf(job);
  if (before.includes(item) === checked)
    throw new JobFlowError("UNCHANGED", "The item is already in that state");
  const after = JOB_CHECKLIST.filter((i) => (i === item ? checked : before.includes(i)));
  const [updated] = await tx
    .update(schema.jobs)
    .set({ checklist: after })
    .where(eq(schema.jobs.id, job.id))
    .returning();
  audit.record({
    section: "jobs",
    action: "update",
    entityType: "job",
    entityId: job.id,
    summaryRu: `${actorName} ${checked ? "отметил(а)" : "снял(а) отметку"} «${item}» в чек-листе заказа ${orderNumber(order.number)}`,
    diff: { before: { checklist: before }, after: { checklist: after } },
  });
  return updated;
}

async function photo(tx: DbExecutor, audit: AuditRecorder, { actorName, job, order }: Locked) {
  if (!job.startedAt) throw new JobFlowError("NOT_STARTED", "Photos after the work come after Start");
  if (job.finishedAt) throw new JobFlowError("ALREADY_FINISHED", "The job is finished");
  if (job.photosAfter >= MAX_PHOTOS)
    throw new JobFlowError("INVALID_INPUT", "Too many photos on one job", { max: MAX_PHOTOS });
  const [updated] = await tx
    .update(schema.jobs)
    .set({ photosAfter: job.photosAfter + 1 })
    .where(eq(schema.jobs.id, job.id))
    .returning();
  audit.record({
    section: "jobs",
    action: "photo_recorded",
    entityType: "job",
    entityId: job.id,
    summaryRu: `${actorName} добавил(а) фото после работы по заказу ${orderNumber(order.number)} (${updated.photosAfter})`,
    diff: { before: { photosAfter: job.photosAfter }, after: { photosAfter: updated.photosAfter } },
  });
  return updated;
}

async function finish(
  tx: DbExecutor,
  audit: AuditRecorder,
  { actorName, job, order }: Locked,
  now: Date,
): Promise<{ job: JobRow; order: OrderRow; billing: Billing | null }> {
  if (!job.startedAt) throw new JobFlowError("NOT_STARTED", "Start the job first");
  if (job.finishedAt) throw new JobFlowError("ALREADY_FINISHED", "The job was finished already");
  assertWorkable(order);
  const missing = JOB_CHECKLIST.filter((i) => !checkedOf(job).includes(i));
  if (missing.length > 0)
    throw new JobFlowError("CHECKLIST_INCOMPLETE", "Tick the whole checklist first", { missing });
  const { minPhotosAfter } = await loadJobRules(tx, now);
  if (job.photosAfter < minPhotosAfter)
    throw new JobFlowError("PHOTOS_MISSING", "Not enough photos after the work", {
      have: job.photosAfter,
      need: minPhotosAfter,
    });

  // The order waits for money once every visit of it is done.
  const others = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.orderId, order.id),
        ne(schema.jobs.id, job.id),
        isNull(schema.jobs.deletedAt),
        isNull(schema.jobs.finishedAt),
      ),
    );
  const bills = others.length === 0 && order.status === "job_scheduled";
  if (bills && (order.finalAmountCents === null || order.finalAmountCents <= 0))
    throw new JobFlowError("AMOUNT_MISSING", "The order has no amount to charge yet", {
      orderNumber: orderNumber(order.number),
    });

  // The server clock; never before the start, which the database also checks.
  const finishedAt = now.getTime() < job.startedAt.getTime() ? job.startedAt : now;
  const [updated] = await tx
    .update(schema.jobs)
    .set({ finishedAt })
    .where(eq(schema.jobs.id, job.id))
    .returning();
  const label = orderNumber(order.number);
  audit.record({
    section: "jobs",
    action: "job_finish",
    entityType: "job",
    entityId: job.id,
    summaryRu: `${actorName} завершил(а) монтаж по заказу ${label}`,
    diff: {
      before: { finishedAt: null },
      after: {
        finishedAt: finishedAt.toISOString(),
        photosAfter: job.photosAfter,
        checklist: checkedOf(job),
      },
    },
  });

  if (!bills) return { job: updated, order, billing: null };
  // An advance paid before the job (recorded by the owner) counts: the order then waits for the
  // rest, or is paid already (invariant 2, and the money check of migration 0006).
  const totalCents = order.finalAmountCents!;
  const [paid] = await tx
    .select({
      confirmed: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)`,
      lastAt: max(schema.payments.paidAt),
    })
    .from(schema.payments)
    .where(and(eq(schema.payments.orderId, order.id), eq(schema.payments.status, "confirmed")));
  const confirmedCents = Number(paid?.confirmed ?? 0);
  const dueCents = totalCents - confirmedCents;
  const next =
    dueCents <= 0
      ? { status: "paid" as const, paidAt: paid?.lastAt ?? finishedAt }
      : { status: confirmedCents > 0 ? ("partially_paid" as const) : ("awaiting_payment" as const) };
  const [billed] = await tx
    .update(schema.orders)
    .set(next)
    .where(and(eq(schema.orders.id, order.id), eq(schema.orders.status, "job_scheduled")))
    .returning();
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu:
      dueCents <= 0
        ? `Заказ ${label} оплачен заранее: монтаж завершён`
        : `Заказ ${label} ждёт оплату: монтаж завершён`,
    diff: {
      before: { status: order.status },
      after: { status: billed.status, finalAmountCents: totalCents, confirmedCents },
    },
  });
  return {
    job: updated,
    order: billed,
    billing:
      dueCents <= 0 ? null : { orderId: order.id, orderNumber: label, amountCents: dueCents, totalCents },
  };
}

/** A repeated tap: the job is already in the state asked for. */
const REPEATS: Record<JobCommand["type"], string> = {
  start: "ALREADY_STARTED",
  finish: "ALREADY_FINISHED",
  check: "UNCHANGED",
  photo: "",
};

/** The job as its installer sees it now, read with their own rows only (RLS). */
export async function readJobProgress(
  db: DbExecutor,
  actor: { role: "installer" | "owner"; personId: string },
  jobId: string,
): Promise<(JobProgress & { id: string }) | null> {
  if (!UUID.test(jobId)) return null;
  return withRowScope(db, rowScopeOf(actor), async (tx) => {
    const [row] = await tx
      .select({ job: schema.jobs, order: schema.orders })
      .from(schema.jobs)
      .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
      .where(
        and(
          eq(schema.jobs.id, jobId),
          eq(schema.jobs.installerId, actor.personId),
          isNull(schema.jobs.deletedAt),
        ),
      );
    return row ? progressOf(row.job, row.order) : null;
  });
}

/**
 * Runs one command of the phone on the person's job. A repeated Start or
 * Finish (a double tap, a retry after a lost answer) writes nothing and
 * returns the job as it is, so the action is idempotent. Throws JobFlowError.
 * Call it as the top-level transaction: it acts as `system` (ADR 0011) and that
 * scope lasts until the end of the transaction, not only this call.
 */
export async function runJobCommand(
  db: DbExecutor,
  context: AuditContext,
  actor: { role: "installer" | "owner"; personId: string },
  jobId: string,
  command: JobCommand,
  now: Date = new Date(),
): Promise<JobActionResult> {
  try {
    return await withAudit(db, context, async (tx, audit) => {
      const locked = await lockOwnJob(tx, actor.personId, jobId);
      switch (command.type) {
        case "start":
          return {
            job: progressOf(await start(tx, audit, locked, now), locked.order),
            billing: null,
            repeated: false,
          };
        case "check":
          return {
            job: progressOf(await check(tx, audit, locked, command.item, command.checked), locked.order),
            billing: null,
            repeated: false,
          };
        case "photo":
          return {
            job: progressOf(await photo(tx, audit, locked), locked.order),
            billing: null,
            repeated: false,
          };
        case "finish": {
          const done = await finish(tx, audit, locked, now);
          return { job: progressOf(done.job, done.order), billing: done.billing, repeated: false };
        }
      }
    });
  } catch (error) {
    if (error instanceof JobFlowError && error.code === REPEATS[command.type]) {
      const job = await readJobProgress(db, actor, jobId);
      if (job) return { job, billing: null, repeated: true };
    }
    throw error;
  }
}
