import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { loadMorningDigest } from "@/server/digest/morning";
import { CheckinError, recordCheckin } from "@/server/goals/checkins";
import {
  loadLaunchPlan,
  OkrError,
  OkrUnchanged,
  removeKeyResult,
  removeObjective,
  saveKeyResult,
  saveObjective,
  saveSprint,
  type KeyResultInput,
} from "@/server/goals/okrs";
import { loadGoalsData, loadSprintObjectives } from "@/server/repositories/db/goals";
import { asOwner, inWorld } from "../installer/world";

// B-51b on a real PostgreSQL, as the app role: the owner loads the launch plan into an installation
// without a sprint, creates and edits sprints, objectives and key results, and every other role is
// refused; «later» key results stay outside the scores and a finished sprint stops counting.

const NO_ID = "00000000-0000-4000-8000-000000000000";

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}
const run = (tx: DbExecutor, query: ReturnType<typeof sql>) => asOwner(tx, () => tx.execute(query));

const personOf = async (tx: DbExecutor, role: string) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = ${role}::user_role and status = 'active' limit 1`,
    )
  )[0]?.id;

type Role = "owner" | "manager" | "installer" | "contractor" | "accountant";
const write = <T>(
  tx: DbExecutor,
  actorId: string,
  fn: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
  role: Role = "owner",
) => withAudit(tx, { actorType: "user", actorId, actorRole: role, channel: "web" }, fn);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (error) {
    if (error instanceof OkrUnchanged) return "UNCHANGED";
    if (error instanceof OkrError || error instanceof CheckinError) return error.code;
    throw error;
  }
};

/** A clean installation has people and settings, but no sprint. */
async function withoutSprints(tx: DbExecutor) {
  for (const statement of [
    "delete from tasks",
    "delete from checkins",
    "delete from key_results",
    "delete from objectives",
    "update stages set okr_set_id = null",
    "delete from sprints",
  ])
    await run(tx, sql.raw(statement));
}

const journal = (tx: DbExecutor, entityType: string, entityId: string) =>
  rows<{ action: string; section: string; summary_ru: string }>(
    tx,
    sql`select action, section, summary_ru from audit_events
        where entity_type = ${entityType} and entity_id = ${entityId} order by seq`,
  );

const now = new Date("2026-12-28T12:00:00-03:00");

describe("OKRs from the panel (B-51b)", () => {
  it("loads the launch plan once: a preparation, the 60-day sprint, one journal entry", async () => {
    await inWorld(async (tx) => {
      const owner = (await personOf(tx, "owner"))!;
      const load = (startsOn: string) =>
        write(tx, owner, (i, a) => loadLaunchPlan(i, a, owner, { startsOn }, now));
      expect(await code(load("2027-01-10"))).toBe("HAS_SPRINTS");

      await withoutSprints(tx);
      expect(await code(load("2027-02-30"))).toBe("INVALID");
      expect(await code(load("2029-01-10"))).toBe("INVALID");
      const plan = await load("2027-01-10");
      expect(plan).toMatchObject({ objectives: 7, keyResults: 15 });
      const sprints = await rows(
        tx,
        sql`select id, starts_on::text, ends_on::text, is_preparation, omtm_metric_key from sprints order by starts_on`,
      );
      expect(sprints).toEqual([
        {
          id: plan.preparationId,
          starts_on: "2026-12-28",
          ends_on: "2027-01-09",
          is_preparation: true,
          omtm_metric_key: null,
        },
        {
          id: plan.sprintId,
          starts_on: "2027-01-10",
          ends_on: "2027-03-10",
          is_preparation: false,
          omtm_metric_key: "lead_to_agreed_quote",
        },
      ]);
      const entries = await journal(tx, "sprint", plan.sprintId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ section: "goals", action: "create" });
      expect(entries[0]!.summary_ru).toContain("подготовка до 09/01/2027, спринт 10/01/2027–10/03/2027");
      expect(await code(load("2027-01-10"))).toBe("HAS_SPRINTS");

      // Goals: the preparation first, not numbered; then sprint 1, without the «later» objective.
      const scope = rowScopeOf({ role: "owner", personId: owner });
      await setRowScope(tx, scope);
      const before = await loadGoalsData(tx, scope, now);
      expect(before.overview.sprint).toEqual({
        number: 0,
        startDate: "2026-12-28",
        day: 1,
        length: 13,
        preparation: true,
      });
      expect(before.objectives).toHaveLength(2);
      const [partners] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from partners where deleted_at is null and created_at <= ${now}::timestamptz`,
      );
      expect(before.objectives[0]!.keyResults[2]).toMatchObject({
        current: partners!.n,
        target: 30,
        bound: true,
      });

      const later = await loadGoalsData(tx, scope, new Date("2027-01-10T09:00:00-03:00"));
      expect(later.overview.sprint).toMatchObject({ number: 1, day: 1, length: 60 });
      expect(later.objectives.map((o) => o.area.ru)).toEqual([
        "Цель 1 · Заказы",
        "Цель 2 · Воронка",
        "Цель 3 · Репутация",
        "Цель 4 · Экономика",
      ]);
    });
  });

  it("refuses everyone but the active owner, and writes nothing", async () => {
    await inWorld(async (tx, w) => {
      const [kr] = await rows<{ id: string; objective_id: string }>(
        tx,
        sql`select id, objective_id from key_results limit 1`,
      );
      const [sprint] = await rows<{ id: string }>(tx, sql`select id from sprints limit 1`);
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente.okr@test.example', 'manager', 'active') returning id`,
      );
      const [formerOwner] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Dona Antiga', 'dona.okr@test.example', 'owner', 'inactive') returning id`,
      );
      const events = () => rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_events`);
      const before = await events();
      const people: [string, Role][] = [
        [manager!.id, "manager"],
        [w.installerA, "installer"],
        [formerOwner!.id, "owner"],
        [NO_ID, "owner"],
        ["not-a-person", "owner"],
      ];
      for (const [id, role] of people) {
        const as = <T>(fn: (i: DbExecutor, a: AuditRecorder) => Promise<T>) =>
          code(
            fn(tx, {
              record: () => {
                throw new Error(`${role} wrote a journal entry`);
              },
            }),
          );
        expect(await as((i, a) => loadLaunchPlan(i, a, id, { startsOn: "2027-01-10" }))).toBe("FORBIDDEN");
        expect(
          await as((i, a) =>
            saveSprint(i, a, id, {
              id: null,
              name: "X",
              startsOn: "2030-01-01",
              endsOn: "2030-01-31",
              preparation: false,
            }),
          ),
        ).toBe("FORBIDDEN");
        expect(
          await as((i, a) =>
            saveObjective(i, a, id, { id: null, sprintId: sprint!.id, titleRu: "X", titlePt: "" }),
          ),
        ).toBe("FORBIDDEN");
        expect(
          await as((i, a) =>
            saveKeyResult(i, a, id, {
              id: kr!.id,
              objectiveId: kr!.objective_id,
              labelRu: "X",
              labelPt: "",
              unit: "count",
              target: 1,
              metric: null,
              later: false,
            }),
          ),
        ).toBe("FORBIDDEN");
        expect(await as((i, a) => removeKeyResult(i, a, id, kr!.id))).toBe("FORBIDDEN");
        expect(await as((i, a) => removeObjective(i, a, id, kr!.objective_id))).toBe("FORBIDDEN");
      }
      expect(await events()).toEqual(before);
    });
  });

  it("creates and edits sprints that never overlap", async () => {
    await inWorld(async (tx) => {
      const owner = (await personOf(tx, "owner"))!;
      const [seeded] = await rows<{ id: string; starts_on: string; ends_on: string }>(
        tx,
        sql`select id, starts_on::text, ends_on::text from sprints`,
      );
      const save = (input: Partial<Parameters<typeof saveSprint>[3]>) =>
        write(tx, owner, (i, a) =>
          saveSprint(i, a, owner, {
            id: null,
            name: "Спринт 2",
            startsOn: "2028-02-01",
            endsOn: "2028-03-31",
            preparation: false,
            ...input,
          }),
        );
      expect(await code(save({ startsOn: seeded!.ends_on, endsOn: seeded!.ends_on }))).toBe("OVERLAP");
      expect(await code(save({ endsOn: "2028-01-31" }))).toBe("INVALID");
      expect(await code(save({ endsOn: "2029-03-31" }))).toBe("INVALID");
      expect(await code(save({ name: "   " }))).toBe("INVALID");
      expect(await code(save({ name: "a\u0000b" }))).toBe("INVALID");
      expect(await code(save({ id: NO_ID }))).toBe("NOT_FOUND");
      const created = await save({});
      expect(await code(save({ id: created.id }))).toBe("UNCHANGED");
      expect(await save({ id: created.id, endsOn: "2028-04-15" })).toEqual({ id: created.id });
      expect(await code(save({ id: seeded!.id, startsOn: seeded!.starts_on, endsOn: "2028-02-01" }))).toBe(
        "INVALID",
      );
      // The main metric follows the kind of sprint: a preparation has none.
      const omtm = async (id: string) =>
        (
          await rows<{ key: string | null }>(
            tx,
            sql`select omtm_metric_key as key from sprints where id = ${id}`,
          )
        )[0]!.key;
      const later = { startsOn: "2028-05-01", endsOn: "2028-05-31" };
      const other = await save({ ...later, name: "Май" });
      expect(await omtm(other.id)).toBe("lead_to_agreed_quote");
      await save({ ...later, name: "Май", id: other.id, preparation: true });
      expect(await omtm(other.id)).toBeNull();
      await save({ ...later, name: "Май", id: other.id });
      expect(await omtm(other.id)).toBe("lead_to_agreed_quote");
      expect((await journal(tx, "sprint", created.id)).map((e) => [e.action, e.summary_ru])).toEqual([
        ["create", "Спринт «Спринт 2» создан: 01/02/2028–31/03/2028"],
        ["update", "Спринт «Спринт 2» изменён: 01/02/2028–31/03/2028 → 01/02/2028–15/04/2028"],
      ]);
    });
  });

  it("edits objectives and key results: scores follow, the unit is fixed after a check-in, «later» does not count", async () => {
    await inWorld(async (tx) => {
      const owner = (await personOf(tx, "owner"))!;
      const [sprint] = await rows<{ id: string }>(tx, sql`select id from sprints`);
      const objective = await write(tx, owner, (i, a) =>
        saveObjective(i, a, owner, { id: null, sprintId: sprint!.id, titleRu: "Новая  цель", titlePt: "" }),
      );
      const base: KeyResultInput = {
        id: null,
        objectiveId: objective.id,
        labelRu: "Звонки",
        labelPt: "Ligações",
        unit: "count",
        target: 10,
        metric: null,
        later: false,
      };
      const save = (input: Partial<KeyResultInput>) =>
        write(tx, owner, (i, a) => saveKeyResult(i, a, owner, { ...base, ...input }));
      expect(await code(save({ target: 0 }))).toBe("INVALID");
      expect(await code(save({ target: 2.5 }))).toBe("INVALID");
      expect(await code(save({ unit: "percent", target: 10_001 }))).toBe("INVALID");
      expect(await code(save({ unit: "boolean", target: 2 }))).toBe("INVALID");
      expect(await code(save({ labelRu: "", labelPt: " " }))).toBe("INVALID");
      expect(await code(save({ metric: "average_ticket" }))).toBe("INVALID");
      expect(await code(save({ metric: "no_such_metric" }))).toBe("INVALID");
      expect(await code(save({ objectiveId: NO_ID }))).toBe("NOT_FOUND");

      const kr = await save({});
      const other = await save({
        labelRu: "Регистрация",
        labelPt: "",
        unit: "boolean",
        target: 1,
        later: true,
      });
      const checkIn = (krId: string, value: number) =>
        write(tx, owner, (i, a) => recordCheckin(i, a, owner, { krId, value, confidence: 6, comment: "" }));
      expect(await code(checkIn(other.id, 1))).toBe("INVALID");
      expect(await checkIn(kr.id, 5)).toMatchObject({ scoreBp: 5_000, objectiveScoreBp: 5_000 });

      const shown = async () => {
        await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
        return (await loadSprintObjectives(tx)).find((o) => o.id === objective.id)!;
      };
      expect(await shown()).toMatchObject({ score: 0.5, title: { ru: "Новая цель", "pt-BR": "Новая цель" } });
      expect((await shown()).keyResults).toHaveLength(1);

      // The target moves both scores; the unit is fixed now that the history is in it.
      expect(await code(save({ id: kr.id }))).toBe("UNCHANGED");
      await save({ id: kr.id, target: 20 });
      expect((await shown()).score).toBe(0.25);
      const [stored] = await rows(
        tx,
        sql`select k.score_bp as kr, o.score_bp as objective from key_results k join objectives o on o.id = k.objective_id where k.id = ${kr.id}`,
      );
      expect(stored).toEqual({ kr: 2_500, objective: 2_500 });
      expect(await code(save({ id: kr.id, unit: "moneyCents" }))).toBe("UNIT_LOCKED");

      // Switched on, the «later» one counts at once.
      await save({
        id: other.id,
        labelRu: "Регистрация",
        labelPt: "",
        unit: "boolean",
        target: 1,
        later: false,
      });
      expect((await shown()).score).toBeCloseTo(0.125, 4);
      expect((await journal(tx, "key_result", other.id)).at(-1)!.summary_ru).toBe(
        "KR «Регистрация» изменён: включён в оценку",
      );
      expect((await journal(tx, "key_result", kr.id)).map((e) => e.action)).toEqual([
        "create",
        "update",
        "update",
      ]);
    });
  });

  it("removes key results and objectives, keeping the check-ins and this week's tasks", async () => {
    await inWorld(async (tx) => {
      const owner = (await personOf(tx, "owner"))!;
      // The seed's week is long past: its tasks have no due date, so they are on the board.
      const [linked] = await rows<{ kr_id: string; objective_id: string; n: number }>(
        tx,
        sql`select t.kr_id, k.objective_id, count(*)::int as n from tasks t join key_results k on k.id = t.kr_id
            where t.deleted_at is null and t.due_date is null group by 1, 2 order by 1 limit 1`,
      );
      await write(tx, owner, (i, a) =>
        recordCheckin(i, a, owner, { krId: linked!.kr_id, value: 1, confidence: 5, comment: "" }),
      );
      await write(tx, owner, (i, a) => removeKeyResult(i, a, owner, linked!.kr_id));
      const [after] = await rows<{ tasks: number; checkins: number }>(
        tx,
        sql`select (select count(*)::int from tasks where kr_id = ${linked!.kr_id}) as tasks,
                   (select count(*)::int from checkins where kr_id = ${linked!.kr_id}) as checkins`,
      );
      expect(after).toMatchObject({ tasks: 0, checkins: 1 });
      expect((await journal(tx, "key_result", linked!.kr_id)).at(-1)!.summary_ru).toContain(
        `задач без KR: ${linked!.n}`,
      );
      expect(await code(write(tx, owner, (i, a) => removeKeyResult(i, a, owner, linked!.kr_id)))).toBe(
        "NOT_FOUND",
      );

      await write(tx, owner, (i, a) => removeObjective(i, a, owner, linked!.objective_id));
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
      expect((await loadSprintObjectives(tx)).some((o) => o.id === linked!.objective_id)).toBe(false);
      const [left] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from key_results where objective_id = ${linked!.objective_id} and deleted_at is null`,
      );
      expect(left!.n).toBe(0);
      expect((await journal(tx, "objective", linked!.objective_id)).at(-1)).toMatchObject({
        action: "delete",
      });
    });
  });

  it("counts Instagram Ads leads, stops with the sprint's last day, and the digest reads the counted values", async () => {
    await inWorld(async (tx) => {
      const owner = (await personOf(tx, "owner"))!;
      await withoutSprints(tx);
      await write(tx, owner, (i, a) => loadLaunchPlan(i, a, owner, { startsOn: "2027-01-10" }, now));
      const lead = (at: string, source: string, status = "open") =>
        run(
          tx,
          sql`insert into leads (client_id, source, status, first_message_at)
              select id, ${source}::lead_source, ${status}::lead_status, ${at}::timestamptz from clients order by name limit 1`,
        );
      const order = (at: string) =>
        run(
          tx,
          sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at)
              select c.id, c.city_id, 'Varão (teste OKR)', 'paid', 80000, ${at}::timestamptz
              from clients c where c.city_id is not null order by c.name limit 1`,
        );
      await lead("2027-01-09T23:59:00-03:00", "ig_ads");
      await lead("2027-01-10T00:01:00-03:00", "ig_ads");
      await lead("2027-02-01T10:00:00-03:00", "ig_ads", "duplicate");
      await lead("2027-02-01T10:00:00-03:00", "referral");
      await lead("2027-03-10T23:30:00-03:00", "ig_ads");
      await lead("2027-03-11T00:30:00-03:00", "ig_ads");
      await order("2027-03-10T23:30:00-03:00");
      await order("2027-03-11T00:30:00-03:00");

      const at = async (day: string) => {
        await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
        const krs = (await loadSprintObjectives(tx, new Date(day))).flatMap((o) => o.keyResults);
        const of = (ru: string) => krs.find((kr) => kr.label.ru.startsWith(ru))!.current;
        return { leads: of("Заявки из рекламы"), paid: of("Оплаченные заказы") };
      };
      expect(await at("2027-01-20T12:00:00-03:00")).toEqual({ leads: 1, paid: 0 });
      expect(await at("2027-03-20T12:00:00-03:00")).toEqual({ leads: 2, paid: 1 });

      // 25 paid orders by the last day: the digest does not call that key result behind, though it had
      // no check-in; the «later» ones are never a risk.
      for (let i = 0; i < 25; i++) await order("2027-01-15T10:00:00-03:00");
      const digest = await loadMorningDigest(tx, new Date("2027-03-01T07:00:00-03:00"));
      const behind = digest.risks.flatMap((r) => (r.kind === "kr" ? [r.labelRu] : []));
      expect(behind).not.toContain("Оплаченные заказы");
      expect(behind).toContain("Экономика заказа посчитана: CAC и маржа сравнены");
      expect(behind.some((label) => label.includes("CNPJ"))).toBe(false);
    });
  });
});
