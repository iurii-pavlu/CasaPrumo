import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf } from "@/server/access/rows";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { isLaterObjective } from "@/features/goals/first-steps-logic";
import { averageScore } from "@/features/goals/logic";
import { recordCheckin } from "@/server/goals/checkins";
import { loadLaunchPlan } from "@/server/goals/okrs";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

type Role = "owner" | "manager" | "contractor" | "installer" | "accountant";

// B-51c on a real PostgreSQL, as the app role: «Первые шаги» reads the whole plan, agrees with Goals
// and is refused to everyone but the owner and a manager.

/** The demo team has no manager or accountant; the scope is all the repository reads of a person. */
const PERSON = "00000000-0000-4000-8000-000000000001";

const idOf = (tx: DbExecutor, role: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id from users where role = ${role}::user_role and status = 'active' limit 1`,
    );
    return rows[0]!.id;
  });
const steps = (tx: DbExecutor, role: Role, personId: string) =>
  dbRepositories(tx, rowScopeOf({ role, personId })).goals.steps();
const write = <T>(
  tx: DbExecutor,
  actorId: string,
  fn: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, fn);

describe("first steps page (B-51c)", () => {
  it("shows the same objectives and scores as Goals", async () => {
    await inWorld(async (tx) => {
      const owner = await idOf(tx, "owner");
      const data = await steps(tx, "owner", owner);
      const goals = await dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner })).goals.load();
      expect(data.sprints).toHaveLength(1);
      const counted = data.sprints[0]!.objectives.filter((o) => !isLaterObjective(o));
      expect(counted.map((o) => [o.id, o.score])).toEqual(goals.objectives.map((o) => [o.id, o.score]));
      expect(counted.flatMap((o) => o.keyResults.map((kr) => [kr.id, kr.current, kr.target]))).toEqual(
        goals.objectives.flatMap((o) => o.keyResults.map((kr) => [kr.id, kr.current, kr.target])),
      );
      // The done marks and the progress come counted, from the same values.
      const krs = counted.flatMap((o) => o.keyResults).filter((kr) => !kr.later);
      expect(krs.map((kr) => kr.done)).toEqual(krs.map((kr) => kr.current >= kr.target));
      expect(data.sprints[0]!.progress).toEqual({
        done: krs.filter((kr) => kr.done).length,
        total: krs.length,
        score: averageScore(goals.objectives.map((o) => o.score)),
      });
    });
  });

  it("shows both sprints of the loaded plan and a mark made on it", async () => {
    await inWorld(async (tx) => {
      const owner = await idOf(tx, "owner");
      await asOwner(tx, async () => {
        for (const statement of [
          "delete from tasks",
          "delete from checkins",
          "delete from key_results",
          "delete from objectives",
          "update stages set okr_set_id = null",
          "delete from sprints",
        ])
          await tx.execute(sql.raw(statement));
      });
      expect((await steps(tx, "owner", owner)).sprints).toEqual([]);
      const { rows } = await asOwner(tx, () =>
        tx.execute<{ day: string }>(
          sql`select ((now() at time zone 'America/Sao_Paulo')::date + 10)::text as day`,
        ),
      );
      await write(tx, owner, (inner, audit) =>
        loadLaunchPlan(inner, audit, owner, { startsOn: rows[0]!.day }),
      );

      const [preparation, sprint] = (await steps(tx, "owner", owner)).sprints;
      expect(preparation).toMatchObject({ preparation: true, title: { "pt-BR": "Preparação" } });
      expect(sprint).toMatchObject({ preparation: false, startsOn: rows[0]!.day });
      expect(sprint!.objectives.filter(isLaterObjective)).toHaveLength(1);
      const tools = preparation!.objectives[1]!.keyResults[0]!;
      expect(tools).toMatchObject({ unit: "percent", current: 0, target: 100, metric: null, later: false });

      await write(tx, owner, (inner, audit) =>
        recordCheckin(inner, audit, owner, { krId: tools.id, value: 5_000, confidence: 7, comment: "" }),
      );
      const marked = (await steps(tx, "manager", PERSON)).sprints[0]!.objectives[1]!;
      expect(marked.keyResults[0]).toMatchObject({ current: 50, confidence: 7 });
      expect(marked.score).toBe(0.25);
      expect(marked.keyResults[0]!.done).toBe(false);

      // The mark that reaches the target makes it done, on the page's data and in the sprint's count.
      const before = (await steps(tx, "manager", PERSON)).sprints[0]!.progress;
      await write(tx, owner, (inner, audit) =>
        recordCheckin(inner, audit, owner, { krId: tools.id, value: 10_000, confidence: 9, comment: "" }),
      );
      const after = (await steps(tx, "manager", PERSON)).sprints[0]!;
      expect(after.objectives[1]!.keyResults[0]!.done).toBe(true);
      expect(after.progress).toMatchObject({ done: before.done + 1, total: before.total });
      expect(after.progress.score).toBeGreaterThan(before.score);
    });
  });

  it("refuses a contractor, an installer and an accountant", async () => {
    await inWorld(async (tx, { installerA }) => {
      const contractor = await idOf(tx, "contractor");
      await expect(steps(tx, "contractor", contractor)).rejects.toBeInstanceOf(AccessDenied);
      await expect(steps(tx, "installer", installerA)).rejects.toBeInstanceOf(AccessDenied);
      await expect(steps(tx, "accountant", PERSON)).rejects.toBeInstanceOf(AccessDenied);
    });
  });
});
