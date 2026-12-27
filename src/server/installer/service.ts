/**
 * The installer's job actions on the phone (B-21a, docs/BACKEND.md §4.4):
 * Start, the checklist, the client's answer about the photos (C-03) and
 * Finish; the photos are uploaded by `addJobPhoto`
 * (B-21b, ./photos.ts) through the same person check and job lock. ADR 0011: an
 * installer writes no table directly; these services check the person (active,
 * installer or owner, the job's own installer), take the times from the server
 * clock, then write as `system` with the journal entry in the same transaction
 * (invariant 7).
 *
 * Finish is the only place an order leaves `job_scheduled` because work was
 * done: to `awaiting_payment`, or `partially_paid` / `paid` when the owner
 * recorded an advance. Then, in a second transaction of the same step, it asks
 * for the order's Pix charge (B-23, `ensureOrderCharge`): the only path that
 * bills an order. The job's end is stored first, so a bank that does not answer
 * never loses the finished work; a repeated Finish asks for the charge again
 * (the same QR, or a new one when it ran out). No payment or payout is written
 * here: those come with the bank's confirmation (B-24).
 */
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { ChecklistItemId } from "@/demo/types";
import { JOB_CHECKLIST, type JobProgress, type PixView } from "@/features/installer/job-flow";
import { photoConsentAnswers, type PhotoConsentAnswer } from "@/features/photo-consent/consent";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext, AuditRecorder, DbExecutor } from "@/server/audit/types";
import { appPixProvider } from "@/server/payments/app-provider";
import { ChargeError, ensureOrderCharge, orderPixViews } from "@/server/payments/charges";
import { PixError } from "@/server/payments/errors";
import { onOrderPaid } from "@/server/payments/order-paid";
import { receivedOf } from "@/server/payments/received";
import type { PixProvider } from "@/server/payments/types";
import { PhotoConsentError } from "@/server/photo-consent/errors";
import { phoneConsentsOf, writeConsent } from "@/server/photo-consent/service";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { JobFlowError } from "./errors";
import { jobPhotosOf } from "./photo-list";
import { loadJobRules } from "./rules";

export type JobCommand =
  | { type: "start" }
  | { type: "finish" }
  | { type: "check"; item: ChecklistItemId; checked: boolean }
  /** What the client answered about the photos of this order in marketing (C-03). */
  | { type: "photoConsent"; answer: PhotoConsentAnswer };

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
  /** The job as stored; after Finish it carries the order's Pix charge (`job.pix`, B-23). */
  job: JobProgress & { id: string };
  /**
   * Set only by the Finish that moved the order out of `job_scheduled` with money
   * still due (`awaiting_payment` or `partially_paid`); null on a repeat.
   */
  billing: Billing | null;
  /** A repeated tap: the job was already in the asked state, nothing was written. */
  repeated: boolean;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Order statuses in which the work itself may be done (a second visit of a paid order too). */
const WORKABLE: ReadonlySet<string> = new Set([
  "job_scheduled",
  "awaiting_payment",
  "partially_paid",
  "paid",
]);

/** Most photos of one kind (before or after) on one job: a stuck button must not upload forever. */
export const MAX_PHOTOS = 50;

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
  z.object({ type: z.literal("photoConsent"), answer: z.enum(photoConsentAnswers) }).strict(),
]);

type JobRow = typeof schema.jobs.$inferSelect;
type OrderRow = typeof schema.orders.$inferSelect;

export interface Locked {
  actorName: string;
  job: JobRow;
  order: OrderRow;
}

const checkedOf = (job: JobRow): ChecklistItemId[] =>
  JOB_CHECKLIST.filter((i) => Array.isArray(job.checklist) && (job.checklist as unknown[]).includes(i));

/** The phone's view of a job (BACKEND §4.4): ready → running → waits for the Pix → paid. */
export function progressOf(
  job: Pick<JobRow, "id" | "startedAt" | "finishedAt" | "checklist" | "photosAfter" | "photosBefore">,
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
    photosBefore: job.photosBefore,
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
export async function lockOwnJob(tx: DbExecutor, actorId: string, jobId: string): Promise<Locked> {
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

export function assertWorkable(order: OrderRow): void {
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

/**
 * The client's answer about the photos, asked on site before Finish (C-03). It
 * belongs to the order, so the next visit shows it too; the owner or a manager
 * can change it later in the order. A «no» the client gave the office is not
 * the installer's to change.
 */
async function answerPhotoConsent(
  tx: DbExecutor,
  audit: AuditRecorder,
  { job, order }: Locked,
  answer: PhotoConsentAnswer,
  now: Date,
) {
  if (!job.startedAt) throw new JobFlowError("NOT_STARTED", "The client is asked once the job has started");
  if (job.finishedAt) throw new JobFlowError("ALREADY_FINISHED", "The job is finished");
  assertWorkable(order);
  try {
    await writeConsent(tx, audit, order, { answer, via: "on_site", recordedBy: job.installerId }, now);
  } catch (error) {
    if (error instanceof PhotoConsentError && error.code === "UNCHANGED")
      throw new JobFlowError("UNCHANGED", "That answer is recorded already");
    if (error instanceof PhotoConsentError && error.code === "DECLINED_IN_OFFICE")
      throw new JobFlowError("PHOTO_CONSENT_DECLINED", "The client declined at the office");
    throw error;
  }
  return job;
}

/** What the phone shows of a job next to its progress: its photos and the client's answer about them. */
export async function photosAndConsent(
  tx: DbExecutor,
  jobId: string,
  orderId: string,
): Promise<Pick<JobProgress, "photos" | "photoConsent" | "photoConsentLocked">> {
  return {
    photos: (await jobPhotosOf(tx, [jobId])).get(jobId) ?? [],
    photoConsent: null,
    ...(await phoneConsentsOf(tx, [orderId])).get(orderId),
  };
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
  // Received money: confirmed payments less their refunds (S1).
  const received = await receivedOf(tx, order.id);
  const paid = { lastAt: received.lastPaidAt };
  const confirmedCents = received.receivedCents;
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
  // Paid in full by advances: the order is closed here, with no Pix to come, so what follows a
  // paid order runs now (B-24): the installers' payout accrual and the margin snapshot (B-19b).
  if (billed.status === "paid") await onOrderPaid(tx, audit, order.id, now);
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
  photoConsent: "UNCHANGED",
};

/** The job as its installer sees it now, read with their own rows only (RLS). */
export async function readJobProgress(
  db: DbExecutor,
  actor: { role: "installer" | "owner"; personId: string },
  jobId: string,
  now: Date = new Date(),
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
    if (!row) return null;
    const progress = {
      ...progressOf(row.job, row.order),
      ...(await photosAndConsent(tx, row.job.id, row.order.id)),
    };
    if (progress.status !== "awaitingPayment" || !row.job.finishedAt) return progress;
    const pix = (await orderPixViews(tx, [row.order], now)).get(row.order.id);
    return pix ? { ...progress, pix } : progress;
  });
}

/** A charge step that wrote nothing: its transaction is rolled back and the view returned. */
class NothingWritten extends Error {
  readonly view: PixView | null;
  constructor(view: PixView | null) {
    super("nothing written");
    this.name = "NothingWritten";
    this.view = view;
  }
}

/**
 * The Pix charge step of Finish (B-23): with the person checked again and the
 * job and its order locked, the order's charge for what is still due (the
 * active one, or a new one). Never throws: the job is finished already, so a
 * failure becomes an error the phone shows with a button to try again (that
 * button sends Finish again).
 */
async function chargeStep(
  db: DbExecutor,
  context: AuditContext,
  actor: { personId: string },
  jobId: string,
  now: Date,
  pix: PixProvider | undefined,
): Promise<PixView | null> {
  try {
    return await withAudit(db, context, async (tx, audit) => {
      const { job, order } = await lockOwnJob(tx, actor.personId, jobId);
      if (!job.finishedAt) throw new NothingWritten(null);
      const { view, wrote } = await ensureOrderCharge(tx, audit, pix ?? appPixProvider(), order, now);
      if (!wrote) throw new NothingWritten(view);
      return view;
    });
  } catch (error) {
    if (error instanceof NothingWritten) return error.view;
    if (error instanceof ChargeError && error.code === "CHARGE_STALE")
      return { state: "error", code: "CHARGE_STALE" };
    const unavailable = error instanceof PixError && error.code.startsWith("PROVIDER_");
    console.error("[installer] Pix charge failed:", errorLabelOf(error));
    return { state: "error", code: unavailable ? "PIX_UNAVAILABLE" : "FAILED" };
  }
}

/** A log label without the error's details (they may hold the bank's answer). */
function errorLabelOf(error: unknown): string {
  if (error instanceof PixError || error instanceof ChargeError || error instanceof JobFlowError)
    return `${error.name} ${error.code}`;
  return error instanceof Error ? error.name : "unknown error";
}

/**
 * Runs one command of the phone on the person's job. A repeated Start or
 * Finish (a double tap, a retry after a lost answer) writes nothing and
 * returns the job as it is, so the action is idempotent; a repeated Finish
 * still asks for the order's Pix charge (the same one, or a new QR when it ran
 * out). Throws JobFlowError. Call it as the top-level transaction: it acts as
 * `system` (ADR 0011) and that scope lasts until the end of the transaction,
 * not only this call. `pix` replaces the process's Pix provider (tests).
 */
export async function runJobCommand(
  db: DbExecutor,
  context: AuditContext,
  actor: { role: "installer" | "owner"; personId: string },
  jobId: string,
  command: JobCommand,
  now: Date = new Date(),
  pix?: PixProvider,
): Promise<JobActionResult> {
  let result: JobActionResult;
  try {
    result = await withAudit(db, context, async (tx, audit) => {
      const locked = await lockOwnJob(tx, actor.personId, jobId);
      let done: { job: JobRow; order: OrderRow; billing: Billing | null };
      switch (command.type) {
        case "start":
          done = { job: await start(tx, audit, locked, now), order: locked.order, billing: null };
          break;
        case "check":
          done = {
            job: await check(tx, audit, locked, command.item, command.checked),
            order: locked.order,
            billing: null,
          };
          break;
        case "photoConsent":
          done = {
            job: await answerPhotoConsent(tx, audit, locked, command.answer, now),
            order: locked.order,
            billing: null,
          };
          break;
        case "finish":
          done = await finish(tx, audit, locked, now);
          break;
      }
      const shown = await photosAndConsent(tx, jobId, done.order.id);
      return {
        job: { ...progressOf(done.job, done.order), ...shown },
        billing: done.billing,
        repeated: false,
      };
    });
  } catch (error) {
    if (!(error instanceof JobFlowError && error.code === REPEATS[command.type])) throw error;
    const job = await readJobProgress(db, actor, jobId, now);
    if (!job) throw error;
    result = { job, billing: null, repeated: true };
  }
  if (command.type !== "finish" || result.job.status !== "awaitingPayment") return result;

  const view = await chargeStep(db, context, actor, jobId, now, pix);
  if (view === null) {
    // Paid in the meantime, or the order does not wait for this job's money: read it as it is.
    const fresh = await readJobProgress(db, actor, jobId, now);
    return fresh ? { ...result, job: fresh } : result;
  }
  return { ...result, job: { ...result.job, pix: view } };
}
