import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import { rowScopeOf, setRowScope, systemScope, type RowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld, type World } from "../installer/world";

// C-05 on a real PostgreSQL, as the app role: the policies of migration 0042 let the roles that open
// Goals read the OKR tables and only the active owner and the server write them, whatever a service forgets.

/** The demo team has no manager or accountant; for them the policies read the role of the scope only. */
const PERSON = "00000000-0000-4000-8000-000000000001";
const TABLES = ["sprints", "objectives", "key_results", "checkins"] as const;
type Table = (typeof TABLES)[number];

const scopeOf = (role: Role | "system"): RowScope =>
  role === "system" ? systemScope : rowScopeOf({ role, personId: PERSON });

/** Runs `fn` in a savepoint under `scope`. */
const as = <T>(tx: DbExecutor, scope: RowScope, fn: (inner: DbExecutor) => Promise<T>): Promise<T> =>
  tx.transaction(async (inner) => {
    await setRowScope(inner, scope);
    return fn(inner);
  });

/** "ok", or the PostgreSQL error code of `fn`, run in a savepoint under `scope`. */
async function outcome(
  tx: DbExecutor,
  scope: RowScope,
  fn: (inner: DbExecutor) => Promise<unknown>,
): Promise<string> {
  try {
    await as(tx, scope, fn);
    return "ok";
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as { code?: string }).code ?? "unknown";
  }
}

async function counts(tx: DbExecutor): Promise<Record<Table, number>> {
  const { rows } = await tx.execute<Record<Table, number>>(
    sql.raw(`select ${TABLES.map((t) => `(select count(*)::int from ${t}) as ${t}`).join(", ")}`),
  );
  return rows[0]!;
}

interface Ids {
  sprint: string;
  objective: string;
  keyResult: string;
  /** The active owner of the demo team. */
  owner: string;
}
const someIds = (tx: DbExecutor) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ [K in keyof Ids]: string }>(
      sql`select s.id as sprint, o.id as objective, k.id as "keyResult",
                 (select id from users where role = 'owner' and status = 'active' limit 1) as owner
          from key_results k join objectives o on o.id = k.objective_id join sprints s on s.id = o.sprint_id
          order by o.position, k.position limit 1`,
    );
    return rows[0]!;
  });

/** The demo set plus one check-in of the owner (the seed has none). */
const inOkrWorld = (fn: (tx: DbExecutor, ids: Ids, world: World) => Promise<void>) =>
  inWorld(async (tx, world) => {
    const ids = await someIds(tx);
    await asOwner(tx, () => tx.execute(inserts(ids).checkins));
    await fn(tx, ids, world);
  });

const inserts = (ids: Ids): Record<Table, ReturnType<typeof sql>> => ({
  sprints: sql`insert into sprints (name, starts_on, ends_on) values ('Teste', '2030-01-01', '2030-01-31')`,
  objectives: sql`insert into objectives (sprint_id, position, title_pt) values (${ids.sprint}, 90, 'Teste')`,
  key_results: sql`insert into key_results (objective_id, position, label_pt, unit, target_value) values (${ids.objective}, 90, 'Teste', 'count', 1)`,
  checkins: sql`insert into checkins (kr_id, value, score_bp, confidence) values (${ids.keyResult}, 1, 100, 5)`,
});

const EDITABLE = ["sprints", "objectives", "key_results"] as const;

describe("row-level security of the OKR tables (C-05)", () => {
  it("shows the goals to every role that opens Goals, and the sprint's days to the accountant", () =>
    inOkrWorld(async (tx) => {
      const all = await asOwner(tx, () => counts(tx));
      for (const table of TABLES) expect(all[table], table).toBeGreaterThan(0);
      const none = { sprints: 0, objectives: 0, key_results: 0, checkins: 0 };

      for (const role of ["owner", "manager", "contractor", "system"] as const)
        expect(await as(tx, scopeOf(role), counts), role).toEqual(all);
      expect(await as(tx, scopeOf("accountant"), counts)).toEqual({ ...none, sprints: all.sprints });
      expect(await as(tx, scopeOf("installer"), counts)).toEqual(none);

      // Nobody named, or a role the policies do not know: nothing (fails closed).
      for (const role of ["", "superuser"]) {
        await tx.execute(
          sql`select set_config('casaprumo.scope_role', ${role}, true), set_config('casaprumo.scope_user', ${PERSON}, true)`,
        );
        expect(await counts(tx), `"${role}"`).toEqual(none);
      }
    }));

  it("refuses any write to every other role, and to an owner who is not active", () =>
    inOkrWorld(async (tx, ids, world) => {
      const content = () =>
        asOwner(tx, async () => {
          const { rows } = await tx.execute<{ all: string }>(
            sql.raw(
              `select ${TABLES.map((t) => `(select md5(string_agg(x::text, '|' order by x.id)) from ${t} x)`).join(" || ")} as all`,
            ),
          );
          return rows[0]!.all;
        });
      const formerOwner = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ id: string }>(
          sql`insert into users (name, email, role, status) values ('Dona Antiga', 'dona.c05@test.example', 'owner', 'inactive') returning id`,
        );
        return rows[0]!.id;
      });
      const refused: [string, RowScope][] = [
        ...(["manager", "installer", "contractor", "accountant"] as const).map((role): [string, RowScope] => [
          role,
          scopeOf(role),
        ]),
        ["a deactivated owner", rowScopeOf({ role: "owner", personId: formerOwner })],
        // A scope that says «owner» but names nobody in `users`, or a person of another role.
        ["an unknown owner", scopeOf("owner")],
        ["an installer as owner", rowScopeOf({ role: "owner", personId: world.installerA })],
      ];
      const before = await content();
      for (const [role, scope] of refused) {
        for (const table of TABLES)
          expect(await outcome(tx, scope, (t) => t.execute(inserts(ids)[table])), `${role} ${table}`).toBe(
            "42501",
          );
        for (const table of EDITABLE) {
          const changed = await as(tx, scope, (t) =>
            t.execute(sql.raw(`update ${table} set updated_at = now() + interval '1 day'`)),
          );
          expect(changed.rowCount, `${role} updates ${table}`).toBe(0);
          const deleted = await as(tx, scope, (t) => t.execute(sql.raw(`delete from ${table}`)));
          expect(deleted.rowCount, `${role} deletes ${table}`).toBe(0);
        }
        // Check-ins are history for everyone (migration 0008).
        for (const statement of ["update checkins set comment = 'x'", "delete from checkins"])
          expect(
            await outcome(tx, scope, (t) => t.execute(sql.raw(statement))),
            `${role}: ${statement}`,
          ).toBe("42501");
      }
      // Nor without a scope.
      await tx.execute(sql`select set_config('casaprumo.scope_role', '', true)`);
      const unscoped = await tx.execute(sql`update key_results set current_value = 0`);
      expect(unscoped.rowCount).toBe(0);
      expect(await content()).toBe(before);
    }));

  it("lets the active owner and the server write, but never rewrite a check-in", () =>
    inOkrWorld(async (tx, ids) => {
      for (const scope of [rowScopeOf({ role: "owner", personId: ids.owner }), systemScope]) {
        const { role } = scope;
        for (const table of TABLES)
          expect(await outcome(tx, scope, (t) => t.execute(inserts(ids)[table])), `${role} ${table}`).toBe(
            "ok",
          );
        for (const table of EDITABLE) {
          const changed = await as(tx, scope, (t) =>
            t.execute(sql.raw(`update ${table} set updated_at = now()`)),
          );
          expect(changed.rowCount, `${role} updates ${table}`).toBeGreaterThan(0);
        }
        expect(await outcome(tx, scope, (t) => t.execute(sql`update checkins set comment = 'x'`))).toBe(
          "42501",
        );
      }
    }));

  it("keeps the screens that read the goals: Goals of a contractor, Finance of the accountant", () =>
    inWorld(async (tx) => {
      const goals = (role: Role) => dbRepositories(tx, scopeOf(role)).goals.load();
      const ofOwner = await goals("owner");
      expect(ofOwner.objectives.length).toBeGreaterThan(0);
      const krs = (data: typeof ofOwner) => data.objectives.map((o) => o.keyResults.map((kr) => kr.id));
      expect(krs(await goals("manager"))).toEqual(krs(ofOwner));
      expect(krs(await goals("contractor"))).toEqual(krs(ofOwner));

      const sprint = async (role: Role) =>
        (await dbRepositories(tx, scopeOf(role)).finance.load()).calendar.periods.sprint;
      const { rows } = await asOwner(tx, () =>
        tx.execute<{ day: string }>(
          sql`select max(starts_on)::text as day from sprints where starts_on <= (now() at time zone 'America/Sao_Paulo')::date`,
        ),
      );
      expect((await sprint("owner")).from).toBe(rows[0]!.day);
      expect(await sprint("accountant")).toEqual(await sprint("owner"));
    }));
});
