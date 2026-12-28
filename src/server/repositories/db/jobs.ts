/**
 * The Jobs schedule and job cards from PostgreSQL (B-06a), in the shapes the
 * Phase A screens read (`JobsData`).
 */
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { JobStatus, ScheduledJob } from "@/demo/jobs";
import type { ChecklistItemId } from "@/demo/types";
import type { JobPhoto } from "@/features/installer/job-flow";
import type { JobsData } from "@/features/jobs/data";
import { mapsTarget, placeLine } from "@/features/orders/client-place";
import { cityNamePt } from "@/lib/city-names";
import { ownJobsOf, type RowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { placeOf } from "@/server/clients/place";
import { jobPhotosOf } from "@/server/installer/photo-list";
import { citySlugs, localDate, localInstant, localTime, orderNumber, peopleOf, typed } from "./shared";

/** dd/mm hh:mm, São Paulo. */
const shortDate = (at: Date) => {
  const s = localInstant(at);
  return `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`;
};

const checklistIds: readonly ChecklistItemId[] = ["vacuum", "floorProtection", "photos"];
const isChecklistId = (v: unknown): v is ChecklistItemId =>
  typeof v === "string" && (checklistIds as readonly string[]).includes(v);

/** Owner-facing state of a job (BACKEND §4.4): planned → in progress → waits for the Pix → paid. */
export function jobStatus(
  job: { startedAt: Date | null; finishedAt: Date | null },
  orderStatus: (typeof schema.orderStatus.enumValues)[number],
): JobStatus {
  if (orderStatus === "paid") return "paid";
  if (job.finishedAt) return "awaiting_pix";
  if (job.startedAt) return "in_progress";
  return "scheduled";
}

/** The stored photos split by kind, oldest first. */
function photoIdsOf(photos: readonly JobPhoto[]): { before: string[]; after: string[] } {
  return {
    before: photos.filter((p) => p.kind === "before").map((p) => p.id),
    after: photos.filter((p) => p.kind === "after").map((p) => p.id),
  };
}

/** Planned length when the job has none: the two-hour slot of the week grid. */
const DEFAULT_MINUTES = 120;

/**
 * The jobs one reader may see (B-11): an installer only their own (BACKEND §1
 * invariant 6), everyone else the whole schedule. Row-level security on
 * `jobs`, `orders` and `clients` (migration 0013) repeats the rule.
 */
export async function loadJobsData(
  db: DbExecutor,
  scope: RowScope,
  now: Date = new Date(),
): Promise<JobsData> {
  const [cities, people] = await Promise.all([citySlugs(db), peopleOf(db)]);
  const onlyInstaller = ownJobsOf(scope);

  const rows = await db
    .select({ job: schema.jobs, order: schema.orders, client: schema.clients })
    .from(schema.jobs)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .where(
      and(
        isNull(schema.jobs.deletedAt),
        onlyInstaller === null ? undefined : eq(schema.jobs.installerId, onlyInstaller),
      ),
    )
    .orderBy(asc(schema.jobs.scheduledAt));

  const reviewRows = await db
    .select({
      orderId: schema.reviewRequests.orderId,
      status: schema.reviewRequests.status,
      sentAt: schema.reviewRequests.sentAt,
      dueAt: schema.reviewRequests.dueAt,
      rating: schema.reviewRequests.rating,
    })
    .from(schema.reviewRequests);
  const reviewOf = new Map(reviewRows.map((r) => [r.orderId, r]));

  const usedRows = await db
    .select({
      jobId: schema.stockMovements.jobId,
      code: schema.inventoryItems.code,
      qty: schema.stockMovements.qty,
    })
    .from(schema.stockMovements)
    .innerJoin(schema.inventoryItems, eq(schema.inventoryItems.id, schema.stockMovements.itemId))
    .where(eq(schema.stockMovements.reason, "job_use"));

  // The stored photos of each job (B-21b): thumbnails on the job card.
  const photosByJob = await jobPhotosOf(
    db,
    rows.map((r) => r.job.id),
  );

  const orderNumbers = await db
    .select({ number: schema.orders.number })
    .from(schema.orders)
    .where(isNull(schema.orders.deletedAt))
    .orderBy(asc(schema.orders.number));

  // The order's installers, for «Сменить мастера» (B1b): staff only, an installer sees only own rows.
  const teamRows =
    onlyInstaller === null
      ? await db
          .select({
            orderId: schema.orderInstallers.orderId,
            userId: schema.orderInstallers.userId,
            shareBp: schema.orderInstallers.shareBp,
          })
          .from(schema.orderInstallers)
          .orderBy(desc(schema.orderInstallers.shareBp), asc(schema.orderInstallers.userId))
      : [];
  const teamOf = (orderId: string, lead: string) =>
    teamRows
      .filter((m) => m.orderId === orderId)
      .map(({ userId, shareBp }) => ({ userId, shareBp }))
      .sort((a, b) => Number(b.userId === lead) - Number(a.userId === lead));

  const jobs: ScheduledJob[] = rows
    .filter(({ job }) => job.scheduledAt !== null)
    .map(({ job, order, client }) => {
      const scheduledAt = job.scheduledAt!;
      const status = jobStatus(job, order.status);
      const request = reviewOf.get(order.id);
      const cityId = cities.get(order.cityId) ?? "blumenau";
      const { point } = placeOf(client);
      const sentAt = request?.sentAt ?? null;
      const consumables = usedRows
        .filter((u) => u.jobId === job.id)
        .map((u) => ({ itemId: u.code, qty: Math.abs(u.qty) }));
      return {
        id: job.id,
        orderNumber: orderNumber(order.number),
        installerId: job.installerId,
        date: localDate(scheduledAt),
        time: localTime(scheduledAt),
        plannedMinutes: job.plannedMinutes ?? DEFAULT_MINUTES,
        cityId,
        district: client.district ?? "",
        place: placeLine(client),
        clientFirstName: client.name,
        point,
        target: mapsTarget({ ...client, point }, cityNamePt[cityId]),
        accessStatus: client.accessStatus ?? "pending",
        title: typed(order.title),
        amountCents: order.finalAmountCents ?? 0,
        status,
        // The installer's brief (surface, anchors) is not stored yet: the order's title stands in (B-21a).
        brief: { service: typed(order.title), surface: typed("—"), anchors: typed("—") },
        checklistDone: (Array.isArray(job.checklist) ? job.checklist : []).filter(isChecklistId),
        ...(job.startedAt && { startedAt: localTime(job.startedAt) }),
        ...(job.finishedAt && { finishedAt: localTime(job.finishedAt) }),
        photos: { before: job.photosBefore, after: job.photosAfter },
        photoIds: photoIdsOf(photosByJob.get(job.id) ?? []),
        consumables,
        ...(status === "paid" && order.paidAt && { paidAt: localTime(order.paidAt) }),
        orderId: order.id,
        scheduledAtIso: scheduledAt.toISOString(),
        ...(onlyInstaller === null && { team: teamOf(order.id, job.installerId) }),
        review: order.reviewStatus,
        ...(sentAt && { reviewSentAt: localTime(sentAt) }),
        ...(request?.rating && { reviewRating: request.rating }),
        ...(request?.status === "queued" && { reviewDueAt: shortDate(request.dueAt) }),
      } satisfies ScheduledJob;
    });

  return {
    today: localDate(now),
    jobs,
    people,
    orderNumbers: orderNumbers.map((o) => orderNumber(o.number)),
    source: "db",
  };
}
