import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { recordCheckin } from "@/server/goals/checkins";
import { PAID_ORDERS_METRIC } from "@/server/goals/metric-keys";
import { createTask, setTaskStatus } from "@/server/goals/tasks";
import { loadFridayReview } from "@/server/repositories/db/friday-review";
import { weekOf } from "@/server/repositories/db/goals";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld } from "../installer/world";

// B-29b on a real PostgreSQL, as the app role: the Friday review counts a
// bound key result at Monday 00:00 and now, starts any other KR at its last
// check-in before the week (unknown without one), ends it at its last
// check-in, and counts the week's tasks per person.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' limit 1`,
    )
  )[0]!.id;

const as = (actorId: string) => ({ actorType: "user", actorId, actorRole: "owner", channel: "web" }) as const;

describe("Friday review on real data (B-29b)", () => {
  it("counts KR changes over the week and the week's tasks", async () => {
    await inWorld(async (tx) => {
      const owner = await ownerOf(tx);
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
      const now = new Date();
      const week = weekOf(localDate(now));
      const weekStart = new Date(`${week.from}T00:00:00-03:00`);

      const [manual] = await rows<{ id: string }>(
        tx,
        sql`select id from key_results where metric_binding is null and unit = 'count' and deleted_at is null order by position limit 1`,
      );
      const [bound] = await rows<{ id: string }>(
        tx,
        sql`select id from key_results where metric_binding = ${PAID_ORDERS_METRIC} and deleted_at is null limit 1`,
      );
      const [sprint] = await rows<{ starts_on: string }>(
        tx,
        sql`select max(starts_on)::text as starts_on from sprints where starts_on <= ${week.to}::date`,
      );
      const sprintBeganThisWeek = sprint!.starts_on >= week.from;

      // Before any check-in this week the manual KR's start is unknown (or 0 in a sprint begun this week).
      let review = await loadFridayReview(tx, now);
      const before = review.values[manual!.id]!;
      if (!sprintBeganThisWeek) {
        const [old] = await rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from checkins where kr_id = ${manual!.id} and created_at < ${weekStart.toISOString()}::timestamptz`,
        );
        if (old!.n === 0) expect(before.start).toBeNull();
      }

      // A check-in one minute before Monday and one now: the week goes 5 → 8.
      await withAudit(tx, as(owner), (inner, audit) =>
        recordCheckin(
          inner,
          audit,
          owner,
          { krId: manual!.id, value: 5, confidence: 6, comment: "" },
          new Date(weekStart.getTime() - 60_000),
        ),
      );
      await withAudit(tx, as(owner), (inner, audit) =>
        recordCheckin(inner, audit, owner, { krId: manual!.id, value: 8, confidence: 7, comment: "" }, now),
      );

      // Tasks of the week: the owner's, one of them done.
      const one = await withAudit(tx, as(owner), (inner, audit) =>
        createTask(
          inner,
          audit,
          owner,
          { assigneeId: owner, title: "Обзор A", locale: "ru", krId: manual!.id },
          now,
        ),
      );
      await withAudit(tx, as(owner), (inner, audit) =>
        createTask(
          inner,
          audit,
          owner,
          { assigneeId: owner, title: "Обзор B", locale: "ru", krId: null },
          now,
        ),
      );
      await withAudit(tx, as(owner), (inner, audit) =>
        setTaskStatus(inner, audit, owner, { taskId: one.id, from: "todo", status: "done" }, now),
      );

      review = await loadFridayReview(tx, now);
      expect(review.source).toBe("db");
      expect(review.planner).toBeNull();
      expect(review.week).toEqual(week);
      expect(review.values[manual!.id]).toEqual({ start: sprintBeganThisWeek ? 0 : 5, end: 8 });

      // The bound KR: paid orders from the sprint's start up to Monday 00:00, and up to now.
      const sprintStart = `${sprint!.starts_on}T00:00:00-03:00`;
      const [paid] = await rows<{ start: number; end: number }>(
        tx,
        sql`select
              count(*) filter (where paid_at <= ${weekStart.toISOString()}::timestamptz)::int as start,
              count(*) filter (where paid_at <= ${now.toISOString()}::timestamptz)::int as end
            from orders where status = 'paid' and deleted_at is null and paid_at >= ${sprintStart}::timestamptz`,
      );
      expect(review.values[bound!.id]).toEqual({
        start: sprintBeganThisWeek ? 0 : paid!.start,
        end: paid!.end,
      });

      // Every KR of the sprint is there.
      expect(Object.keys(review.values).sort()).toEqual(review.keyResults.map((kr) => kr.id).sort());

      const mine = review.tasks.find((p) => p.assigneeId === owner)!;
      expect(mine.done).toBeGreaterThanOrEqual(1);
      expect(mine.total).toBeGreaterThanOrEqual(2);
      expect(mine.line.ru).toContain("·");
    });
  });
});
