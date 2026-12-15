/**
 * Team from PostgreSQL (B-06b): people from `users`, their month-to-date
 * stats from verified events (paid orders, reviews, job start times,
 * warranty cases), pay models and tools held, in the shapes the Phase A Team
 * screens read (`TeamData`).
 *
 * Grade, monthly target and skill counts have no columns yet: they stay
 * empty with the database until the person-card fields come (A-28b/A-29
 * review list). Positions are kept in one language, as typed.
 */
import { and, asc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ToolRecord } from "@/demo/stock";
import type { MemberStats, TeamMember } from "@/demo/team";
import type { TeamData } from "@/features/team/data";
import type { DbExecutor } from "@/server/audit/types";
import { loadPayModels } from "./finance";
import { localDate, peopleOf, typed } from "./shared";

/** A job counts as started on time up to this many minutes after the scheduled time. */
export const ON_TIME_GRACE_MINUTES = 15;

/** São Paulo month around `now`: its first instant and the next month's. */
export function monthBounds(now: Date): { from: Date; to: Date } {
  const [year, month] = localDate(now).split("-").map(Number);
  const pad = (n: number) => String(n).padStart(2, "0");
  const next = month === 12 ? `${year + 1}-01` : `${year}-${pad(month + 1)}`;
  return {
    from: new Date(`${year}-${pad(month)}-01T00:00:00-03:00`),
    to: new Date(`${next}-01T00:00:00-03:00`),
  };
}

/** Month-to-date stats of each installer, by user id. */
async function installerStats(
  db: DbExecutor,
  installerIds: string[],
  now: Date,
): Promise<Map<string, MemberStats>> {
  const stats = new Map<string, MemberStats>();
  if (installerIds.length === 0) return stats;
  const { from, to } = monthBounds(now);

  // Orders closed this month (paid), per installer on the order.
  const paid = await db
    .select({
      userId: schema.orderInstallers.userId,
      orderId: schema.orders.id,
      amountCents: schema.orders.finalAmountCents,
    })
    .from(schema.orderInstallers)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.orderInstallers.orderId))
    .where(
      and(
        inArray(schema.orderInstallers.userId, installerIds),
        isNull(schema.orders.deletedAt),
        gte(schema.orders.paidAt, from),
        lt(schema.orders.paidAt, to),
      ),
    );
  const orderIds = [...new Set(paid.map((p) => p.orderId))];
  const [reviews, jobs, warranty] =
    orderIds.length === 0
      ? [[], [], []]
      : [
          await db
            .select({ orderId: schema.reviews.orderId, rating: schema.reviews.rating })
            .from(schema.reviews)
            .where(and(isNull(schema.reviews.deletedAt), inArray(schema.reviews.orderId, orderIds))),
          await db
            .select({
              orderId: schema.jobs.orderId,
              installerId: schema.jobs.installerId,
              scheduledAt: schema.jobs.scheduledAt,
              startedAt: schema.jobs.startedAt,
            })
            .from(schema.jobs)
            .where(and(isNull(schema.jobs.deletedAt), inArray(schema.jobs.orderId, orderIds))),
          await db
            .select({ orderId: schema.cases.orderId })
            .from(schema.cases)
            .where(
              and(
                isNull(schema.cases.deletedAt),
                eq(schema.cases.type, "warranty"),
                inArray(schema.cases.orderId, orderIds),
              ),
            ),
        ];
  const reworked = new Set(warranty.map((c) => c.orderId));

  for (const userId of installerIds) {
    const own = paid.filter((p) => p.userId === userId);
    const ids = new Set(own.map((p) => p.orderId));
    const onTime = new Set(
      jobs
        .filter(
          (j) =>
            j.installerId === userId &&
            ids.has(j.orderId) &&
            j.scheduledAt !== null &&
            j.startedAt !== null &&
            j.startedAt.getTime() <= j.scheduledAt.getTime() + ON_TIME_GRACE_MINUTES * 60_000,
        )
        .map((j) => j.orderId),
    );
    stats.set(userId, {
      jobsDone: ids.size,
      revenueCents: own.reduce((sum, p) => sum + (p.amountCents ?? 0), 0),
      reviewStars: reviews.filter((r) => r.orderId !== null && ids.has(r.orderId)).map((r) => r.rating),
      onTimeJobs: onTime.size,
      reworkJobs: [...ids].filter((id) => reworked.has(id)).length,
    });
  }
  return stats;
}

export async function loadTeamData(db: DbExecutor, now: Date = new Date()): Promise<TeamData> {
  const people = await peopleOf(db);
  const users = await db
    .select({
      id: schema.users.id,
      role: schema.users.role,
      position: schema.users.position,
      status: schema.users.status,
      createdAt: schema.users.createdAt,
    })
    .from(schema.users)
    .orderBy(asc(schema.users.createdAt), asc(schema.users.name));
  const stats = await installerStats(
    db,
    users.filter((u) => u.role === "installer").map((u) => u.id),
    now,
  );
  const members: TeamMember[] = users.map((u) => {
    const own = stats.get(u.id);
    return {
      personId: u.id,
      position: typed(u.position ?? ""),
      // An invited person has not signed in yet: not active on the team.
      status: u.status === "active" ? "active" : "inactive",
      since: localDate(u.createdAt),
      ...(own && { stats: own }),
    };
  });

  const toolRows = await db.select().from(schema.tools).orderBy(asc(schema.tools.createdAt));
  const assignments = await db
    .select()
    .from(schema.toolAssignments)
    .orderBy(asc(schema.toolAssignments.issuedAt));
  const tools: ToolRecord[] = toolRows.map((tool) => {
    // The open assignment, or the last one when the tool is back.
    const last = assignments.filter((a) => a.toolId === tool.id).at(-1);
    return {
      id: tool.id,
      name: { ru: tool.nameRu, "pt-BR": tool.namePt },
      serial: tool.serial,
      issuedTo: last?.userId ?? null,
      issuedAt: last ? localDate(last.issuedAt) : null,
      returnedAt: last?.returnedAt ? localDate(last.returnedAt) : null,
    };
  });

  return { people, members, payModels: await loadPayModels(db), tools };
}
