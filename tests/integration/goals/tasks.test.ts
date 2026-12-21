import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { createTask, setTaskStatus, TaskError } from "@/server/goals/tasks";
import { loadGoalsData } from "@/server/repositories/db/goals";
import { asOwner, inWorld } from "../installer/world";

// B-29a on a real PostgreSQL, as the app role with row-level security: the
// owner adds tasks of the week for anyone and moves any task on; a manager or
// contractor adds and moves only their own; a change made meanwhile on
// another device is not overwritten; every write is one journal entry.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: string) => {
  const found = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by created_at limit 1`,
  );
  if (found[0]) return found[0].id;
  const made = await rows<{ id: string }>(
    tx,
    sql`insert into users (name, email, role, status) values (${`Test ${role}`}, ${`${role}@example.test`}, ${role}, 'active') returning id`,
  );
  return made[0]!.id;
};

type Writer = "owner" | "manager" | "contractor";

async function people(tx: DbExecutor) {
  return {
    owner: await personOf(tx, "owner"),
    manager: await personOf(tx, "manager"),
    contractor: await personOf(tx, "contractor"),
    installer: await personOf(tx, "installer"),
  };
}

const kr = (tx: DbExecutor) =>
  rows<{ id: string }>(
    tx,
    sql`select id from key_results where deleted_at is null order by position limit 1`,
  ).then((r) => r[0]!.id);

const as = (tx: DbExecutor, actorId: string, role: Writer) =>
  ({ actorType: "user", actorId, actorRole: role, channel: "web" }) as const;

const add = (
  tx: DbExecutor,
  actorId: string,
  role: Writer,
  input: Parameters<typeof createTask>[3],
  now?: Date,
) => withAudit(tx, as(tx, actorId, role), (inner, audit) => createTask(inner, audit, actorId, input, now));

const move = (tx: DbExecutor, actorId: string, role: Writer, input: Parameters<typeof setTaskStatus>[3]) =>
  withAudit(tx, as(tx, actorId, role), (inner, audit) => setTaskStatus(inner, audit, actorId, input));

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (error) {
    if (error instanceof TaskError) return error.code;
    throw error;
  }
};

const taskRow = (tx: DbExecutor, id: string) =>
  rows<{
    status: string;
    done_at: string | null;
    due_date: string;
    title_ru: string | null;
    title_pt: string | null;
  }>(
    tx,
    sql`select status, done_at::text, due_date::text, title_ru, title_pt from tasks where id = ${id}`,
  ).then((r) => r[0]!);

const journal = (tx: DbExecutor, id: string) =>
  rows<{ section: string; action: string; summary_ru: string }>(
    tx,
    sql`select section, action, summary_ru from audit_events where entity_type = 'task' and entity_id = ${id} order by seq`,
  );

describe("tasks of the week (B-29a)", () => {
  it("the owner adds a task for a person, due this Sunday, and moves it to done and back", async () => {
    await inWorld(async (tx) => {
      const p = await people(tx);
      const krId = await kr(tx);
      // Wednesday 2026-12-16, 10:00 in São Paulo: the week ends on Sunday the 20th.
      const now = new Date("2026-12-16T13:00:00Z");
      const saved = await add(
        tx,
        p.owner,
        "owner",
        { assigneeId: p.manager, title: "  Ligar  para 3 arquitetos ", locale: "pt-BR", krId },
        now,
      );
      expect(saved).toMatchObject({ assigneeId: p.manager, krId, status: "todo", dueDate: "2026-12-20" });
      expect(await taskRow(tx, saved.id)).toMatchObject({
        status: "todo",
        done_at: null,
        title_ru: null,
        title_pt: "Ligar para 3 arquitetos",
      });

      await move(tx, p.owner, "owner", { taskId: saved.id, from: "todo", status: "in_progress" });
      await move(tx, p.owner, "owner", { taskId: saved.id, from: "in_progress", status: "done" });
      expect((await taskRow(tx, saved.id)).done_at).not.toBeNull();
      await move(tx, p.owner, "owner", { taskId: saved.id, from: "done", status: "todo" });
      expect(await taskRow(tx, saved.id)).toMatchObject({ status: "todo", done_at: null });

      const entries = await journal(tx, saved.id);
      expect(entries.map((e) => `${e.section}/${e.action}`)).toEqual([
        "goals/create",
        "goals/update",
        "goals/update",
        "goals/update",
      ]);
      expect(entries[0]!.summary_ru).toContain("Задача недели «Ligar para 3 arquitetos» для");
      expect(entries[2]!.summary_ru).toContain("в работе → готово");
    });
  });

  it("a manager or contractor writes only their own tasks; other roles none", async () => {
    await inWorld(async (tx) => {
      const p = await people(tx);
      const krId = await kr(tx);
      const own = await add(tx, p.contractor, "contractor", {
        assigneeId: p.contractor,
        title: "Novo criativo",
        locale: "pt-BR",
        krId,
      });
      expect(
        await code(
          add(tx, p.contractor, "contractor", { assigneeId: p.manager, title: "x", locale: "ru", krId }),
        ),
      ).toBe("FORBIDDEN");
      const managers = await add(tx, p.manager, "manager", {
        assigneeId: p.manager,
        title: "Обзвонить лиды",
        locale: "ru",
        krId: null,
      });

      // The contractor cannot see the manager's task, so it is not found (row-level security).
      expect(
        await code(
          move(tx, p.contractor, "contractor", { taskId: managers.id, from: "todo", status: "done" }),
        ),
      ).toBe("NOT_FOUND");
      expect(
        await code(
          move(tx, p.contractor, "contractor", { taskId: own.id, from: "todo", status: "in_progress" }),
        ),
      ).toBe("ok");
      // The owner moves anyone's task.
      expect(
        await code(move(tx, p.owner, "owner", { taskId: managers.id, from: "todo", status: "done" })),
      ).toBe("ok");
      // An installer writes no tasks.
      expect(
        await code(
          withAudit(tx, as(tx, p.installer, "owner"), (inner, audit) =>
            createTask(inner, audit, p.installer, {
              assigneeId: p.installer,
              title: "x",
              locale: "ru",
              krId: null,
            }),
          ),
        ),
      ).toBe("FORBIDDEN");
    });
  });

  it("does not overwrite a change made meanwhile, and refuses bad input", async () => {
    await inWorld(async (tx) => {
      const p = await people(tx);
      const krId = await kr(tx);
      const saved = await add(tx, p.owner, "owner", {
        assigneeId: p.owner,
        title: "Чек-ин KR",
        locale: "ru",
        krId,
      });
      await move(tx, p.owner, "owner", { taskId: saved.id, from: "todo", status: "in_progress" });
      // A second device still shows "not started".
      expect(
        await code(move(tx, p.owner, "owner", { taskId: saved.id, from: "todo", status: "in_progress" })),
      ).toBe("STALE");
      expect(
        await code(
          move(tx, p.owner, "owner", { taskId: saved.id, from: "in_progress", status: "in_progress" }),
        ),
      ).toBe("INVALID");
      expect(
        await code(add(tx, p.owner, "owner", { assigneeId: p.owner, title: "   ", locale: "ru", krId })),
      ).toBe("INVALID");
      expect(
        await code(
          add(tx, p.owner, "owner", { assigneeId: p.owner, title: "x".repeat(201), locale: "ru", krId }),
        ),
      ).toBe("INVALID");
      expect(
        await code(
          add(tx, p.owner, "owner", {
            assigneeId: p.owner,
            title: "x",
            locale: "ru",
            krId: "00000000-0000-7000-8000-000000000000",
          }),
        ),
      ).toBe("NOT_FOUND");
      expect(
        await code(move(tx, p.owner, "owner", { taskId: "not-a-task", from: "todo", status: "done" })),
      ).toBe("NOT_FOUND");
    });
  });

  it("shows a new task on this week's board, to its assignee and the owner only", async () => {
    await inWorld(async (tx) => {
      const p = await people(tx);
      const krId = await kr(tx);
      const now = new Date();
      const saved = await add(
        tx,
        p.owner,
        "owner",
        { assigneeId: p.manager, title: "Visitar showroom", locale: "pt-BR", krId },
        now,
      );

      await setRowScope(tx, rowScopeOf({ role: "owner", personId: p.owner }));
      const ownerSees = await loadGoalsData(tx, rowScopeOf({ role: "owner", personId: p.owner }), now);
      expect(ownerSees.weekTasks.find((t) => t.id === saved.id)?.title).toEqual({
        ru: "Visitar showroom",
        "pt-BR": "Visitar showroom",
      });

      const managerScope = rowScopeOf({ role: "manager", personId: p.manager });
      await setRowScope(tx, managerScope);
      expect((await loadGoalsData(tx, managerScope, now)).weekTasks.map((t) => t.id)).toContain(saved.id);

      const contractorScope = rowScopeOf({ role: "contractor", personId: p.contractor });
      await setRowScope(tx, contractorScope);
      expect((await loadGoalsData(tx, contractorScope, now)).weekTasks.map((t) => t.id)).not.toContain(
        saved.id,
      );
    });
  });
});
