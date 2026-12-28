/**
 * The installer phone app's data from PostgreSQL (B-21a): the signed-in
 * person's own jobs only, read under their row scope (B-11, ADR 0011), so an
 * installer's screen can never show another installer's job even if a filter
 * here were wrong. The owner opening `/m` sees their own jobs too (usually none).
 */
import { connection } from "next/server";
import { and, asc, countDistinct, eq, gte, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { InstallerAgendaJob, InstallerJob } from "@/demo/types";
import {
  demoInstallerData,
  inRouteOrder,
  type InstallerData,
  type InstallerHelpVisit,
  type RouteStop,
} from "@/features/installer/data";
import { JOB_CHECKLIST, type JobProgress } from "@/features/installer/job-flow";
import type { PhoneMeasurements } from "@/features/installer/measure-form";
import { mapsTarget, placeLine } from "@/features/orders/client-place";
import { cityNamePt } from "@/lib/city-names";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { requestAccess } from "@/server/access/session";
import type { DbExecutor } from "@/server/audit/types";
import { placeOf } from "@/server/clients/place";
import { phoneMeasurementsOf } from "@/server/measurements/service";
import { pixTestMode } from "@/server/payments/app-provider";
import { orderPixViews } from "@/server/payments/charges";
import { receivedByOrder } from "@/server/payments/received";
import { phoneConsentsOf } from "@/server/photo-consent/service";
import { appDb, dataSource } from "@/server/repositories";
import { citySlugs, localDate, localTime, orderNumber } from "@/server/repositories/db/shared";
import { monthBounds } from "@/server/repositories/db/team";
import { loadMeasurementTemplates } from "@/server/settings/measurement-templates";
import { jobPhotosOf } from "./photo-list";
import { loadJobRules } from "./rules";
import { progressOf } from "./service";

/** Days after today on the agenda (S-28). */
const AGENDA_DAYS = 7;
/** A job that starts within this many minutes of its slot counts as on time. */
const ON_TIME_GRACE_MS = 15 * 60_000;

const DAY_MS = 86_400_000;

/** "2026-12-08" plus n days. */
function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** One visit of the route (MAP-2): what is needed to get there, the client by first name only. */
function routeStop(
  {
    job,
    order,
    client,
  }: {
    job: typeof schema.jobs.$inferSelect;
    order: typeof schema.orders.$inferSelect;
    client: typeof schema.clients.$inferSelect;
  },
  cityId: RouteStop["cityId"],
  today: string,
  leadName: string | null,
): RouteStop {
  const date = job.scheduledAt ? localDate(job.scheduledAt) : today;
  const { point } = placeOf(client);
  return {
    id: job.id,
    orderNumber: orderNumber(order.number),
    // Started earlier and not finished: it is where the person is today.
    date: date < today ? today : date,
    time: job.scheduledAt ? localTime(job.scheduledAt) : "",
    clientFirstName: client.name.trim().split(/\s+/)[0] ?? "",
    place: placeLine(client),
    district: client.district ?? "",
    cityId,
    accessStatus: client.accessStatus ?? "pending",
    summary: client.district ? `${order.title} · ${client.district}` : order.title,
    point,
    target: mapsTarget({ ...client, point }, cityNamePt[cityId]),
    leadName,
    state: job.finishedAt ? "done" : job.startedAt ? "running" : "planned",
  };
}

/** The person's day, read with their own rows only. */
export async function loadInstallerDay(
  db: DbExecutor,
  person: { personId: string; name: string },
  now: Date,
): Promise<InstallerData> {
  const { personId } = person;
  const today = localDate(now);
  const lastAgendaDay = addDays(today, AGENDA_DAYS);
  // Up to the end of the last agenda day, São Paulo time.
  const until = new Date(`${addDays(lastAgendaDay, 1)}T00:00:00-03:00`);
  const [cities, rules, { templates }] = await Promise.all([
    citySlugs(db),
    loadJobRules(db, now),
    loadMeasurementTemplates(db, now),
  ]);

  const rows = await db
    .select({ job: schema.jobs, order: schema.orders, client: schema.clients })
    .from(schema.jobs)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .where(
      and(
        eq(schema.jobs.installerId, personId),
        isNull(schema.jobs.deletedAt),
        isNull(schema.orders.deletedAt),
        or(
          // Started and not finished: stays on Today until it is finished, whatever its day.
          and(isNotNull(schema.jobs.startedAt), isNull(schema.jobs.finishedAt)),
          and(isNotNull(schema.jobs.scheduledAt), lt(schema.jobs.scheduledAt, until)),
        ),
      ),
    )
    .orderBy(asc(schema.jobs.scheduledAt));

  // Confirmed payments per order (an advance): the phone shows what is still due, not the full price.
  const orderIds = [...new Set(rows.map((r) => r.order.id))];
  // Received money: confirmed payments less their refunds (S1).
  const confirmed = await receivedByOrder(db, orderIds);

  // The photos of the jobs on Today (B-21b): the strip under each job.
  const photosByJob = await jobPhotosOf(
    db,
    rows.map((r) => r.job.id),
  );

  // What each order's client answered about the photos (C-03): asked before Finish.
  const consents = await phoneConsentsOf(db, orderIds);

  /** On Today: a job of the day, or one started earlier and still running. */
  const onToday = (job: (typeof rows)[number]["job"]) =>
    !job.scheduledAt ||
    localDate(job.scheduledAt) === today ||
    (job.startedAt !== null && job.finishedAt === null);

  // What was measured on the orders of Today (C-08), on this visit or an earlier one.
  const measured = await phoneMeasurementsOf(db, personId, [
    ...new Set(rows.filter((r) => onToday(r.job)).map((r) => r.order.id)),
  ]);

  // The Pix charge of each order that waits for money (B-23): the QR on the phone.
  const pixByOrder = await orderPixViews(
    db,
    rows.filter((r) => r.job.finishedAt).map((r) => r.order),
    now,
  );

  const jobs: InstallerJob[] = [];
  const progress: Record<string, JobProgress> = {};
  const measurements: PhoneMeasurements = { templates, byJob: {} };
  const agenda: InstallerAgendaJob[] = [];
  const route: RouteStop[] = [];
  for (const { job, order, client } of rows) {
    const date = job.scheduledAt ? localDate(job.scheduledAt) : today;
    const district = client.district ?? "";
    const cityId = cities.get(order.cityId) ?? "blumenau";
    const accessStatus = client.accessStatus ?? "pending";
    const summary = district ? `${order.title} · ${district}` : order.title;
    if (onToday(job)) {
      if (order.status === "lost") continue;
      route.push(routeStop({ job, order, client }, cityId, today, null));
      jobs.push({
        id: job.id,
        orderNumber: orderNumber(order.number),
        scheduledTime: job.scheduledAt ? localTime(job.scheduledAt) : "",
        // The installer is told the client's first name only.
        clientFirstName: client.name.trim().split(/\s+/)[0] ?? "",
        place: placeLine(client),
        district,
        cityId,
        accessStatus,
        summary,
        // Surface and anchors are not stored yet: the order's title stands in (as on Jobs).
        details: { service: order.title, surface: "—", anchors: "—" },
        checklist: [...JOB_CHECKLIST],
        // Paid: the price; otherwise what is still due after any advance (what the Pix will ask).
        amountCents:
          order.status === "paid"
            ? (order.finalAmountCents ?? 0)
            : Math.max(0, (order.finalAmountCents ?? 0) - (confirmed.get(order.id) ?? 0)),
      });
      const jobProgress = {
        ...progressOf(job, order),
        photos: photosByJob.get(job.id) ?? [],
        photoConsent: null,
        ...consents.get(order.id),
      };
      const pix = jobProgress.status === "awaitingPayment" ? pixByOrder.get(order.id) : undefined;
      progress[job.id] = pix ? { ...jobProgress, pix } : jobProgress;
      measurements.byJob[job.id] = (measured.get(order.id) ?? []).map((set) => ({
        ...set,
        // Only what this person took on this very visit is continued here (`saveMeasurements`).
        mine: set.jobId === job.id && set.takenBy.id === personId,
      }));
    } else if (date > today && date <= lastAgendaDay && !job.startedAt && order.status !== "lost") {
      route.push(routeStop({ job, order, client }, cityId, today, null));
      agenda.push({
        id: job.id,
        date,
        time: job.scheduledAt ? localTime(job.scheduledAt) : "",
        district,
        cityId,
        accessStatus,
        summary,
      });
    }
  }

  // Visits the person helps on (B1c): another installer's, on an order the person is on. Row
  // security shows them (migration 0032); the phone's steps stay with the lead (`lockOwnJob`).
  const helpRows = await db
    .select({ job: schema.jobs, order: schema.orders, client: schema.clients, lead: schema.users.name })
    .from(schema.jobs)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .innerJoin(schema.users, eq(schema.users.id, schema.jobs.installerId))
    .innerJoin(
      schema.orderInstallers,
      and(
        eq(schema.orderInstallers.orderId, schema.jobs.orderId),
        eq(schema.orderInstallers.userId, personId),
      ),
    )
    .where(
      and(
        ne(schema.jobs.installerId, personId),
        isNull(schema.jobs.deletedAt),
        isNull(schema.orders.deletedAt),
        ne(schema.orders.status, "lost"),
        isNull(schema.jobs.finishedAt),
        isNotNull(schema.jobs.scheduledAt),
        lt(schema.jobs.scheduledAt, until),
      ),
    )
    .orderBy(asc(schema.jobs.scheduledAt));
  const helpNow = helpRows.filter(
    ({ job }) => localDate(job.scheduledAt!) >= today || job.startedAt !== null,
  );
  for (const { lead, ...visit } of helpNow)
    route.push(routeStop(visit, cities.get(visit.order.cityId) ?? "blumenau", today, lead));
  const helping: InstallerHelpVisit[] = helpNow.map(({ job, order, client, lead }) => ({
    id: job.id,
    orderNumber: orderNumber(order.number),
    date: localDate(job.scheduledAt!),
    time: localTime(job.scheduledAt!),
    clientFirstName: client.name.trim().split(/\s+/)[0] ?? "",
    place: placeLine(client),
    district: client.district ?? "",
    cityId: cities.get(order.cityId) ?? "blumenau",
    accessStatus: client.accessStatus ?? "pending",
    summary: client.district ? `${order.title} · ${client.district}` : order.title,
    leadName: lead,
    running: job.startedAt !== null,
  }));

  const { from, to } = monthBounds(now);
  const [done] = await db
    .select({ n: countDistinct(schema.orders.id) })
    .from(schema.orders)
    .innerJoin(schema.jobs, eq(schema.jobs.orderId, schema.orders.id))
    .where(
      and(
        eq(schema.jobs.installerId, personId),
        isNull(schema.jobs.deletedAt),
        eq(schema.orders.status, "paid"),
        gte(schema.orders.paidAt, from),
        lt(schema.orders.paidAt, to),
      ),
    );

  const worked = await db
    .select({
      scheduledAt: schema.jobs.scheduledAt,
      startedAt: schema.jobs.startedAt,
      finishedAt: schema.jobs.finishedAt,
    })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.installerId, personId),
        isNull(schema.jobs.deletedAt),
        isNotNull(schema.jobs.finishedAt),
        gte(schema.jobs.finishedAt, from),
        lt(schema.jobs.finishedAt, to),
      ),
    );
  let minutesWorked = 0;
  let onTimeJobs = 0;
  for (const w of worked) {
    if (!w.startedAt || !w.finishedAt) continue;
    minutesWorked += Math.round((w.finishedAt.getTime() - w.startedAt.getTime()) / 60_000);
    if (w.scheduledAt && w.startedAt.getTime() <= w.scheduledAt.getTime() + ON_TIME_GRACE_MS) onTimeJobs += 1;
  }

  const [payout] = await db
    .select({ amountCents: schema.payouts.amountCents, dueOn: schema.payouts.dueOn })
    .from(schema.payouts)
    .where(and(eq(schema.payouts.userId, personId), eq(schema.payouts.status, "due")))
    .orderBy(asc(schema.payouts.dueOn))
    .limit(1);

  return {
    source: "db",
    today,
    jobs,
    progress,
    measurements,
    agenda,
    helping,
    route: inRouteOrder(route),
    doneThisMonth: Number(done?.n ?? 0),
    minPhotosAfter: rules.minPhotosAfter,
    pixTestMode: pixTestMode(),
    profile: {
      name: person.name,
      // Grade, target and skills have no columns yet (as on Team, team.ts).
      grade: null,
      monthlyTarget: null,
      skills: [],
      // Reviews are not readable by an installer (B-11): the line is hidden.
      month: { jobsWorked: worked.length, minutesWorked, onTimeJobs, fiveStarReviews: null },
      payout: payout
        ? { accruedCents: Number(payout.amountCents), nextPayoutDate: String(payout.dueOn) }
        : null,
    },
  };
}

/**
 * What `/m` shows: the demo set, or the signed-in person's day from the
 * database. Call after `guardPage({ installerApp: true })`.
 */
export async function loadInstallerData(now: Date = new Date()): Promise<InstallerData> {
  if (dataSource() === "demo") return demoInstallerData;
  await connection();
  const access = await requestAccess();
  if (access.mode !== "real" || !access.viewer) throw new AccessDenied(401);
  const viewer = access.viewer;
  return withRowScope(await appDb(), rowScopeOf(viewer), (tx) => loadInstallerDay(tx, viewer, now));
}
