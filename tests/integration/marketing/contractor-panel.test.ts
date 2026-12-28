import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf, setRowScope, type RowScope } from "@/server/access/rows";
import { auditContextFromRequest, auditedExport, type DbExecutor } from "@/server/audit";
import { contractorReportFile } from "@/server/exports/contractor";
import { loadContractorPanel } from "@/server/marketing/contractor-panel";
import { runSqlReadonly } from "@/server/reporting/run-sql";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

// C-15 on a real PostgreSQL, as the app role with row-level security: two ads contractors, and what
// each may read. March 2027, where the demo set has nothing; today is 16/03, so 7 days are 10–16/03.
//
//   contractor A  TPA01 Meta, Blumenau: spend 01/03 R$ 40,00, 10/03 R$ 100,00, 12/03 R$ 50,00;
//                       2 leads of 10/03, both paid: R$ 450,00 on 13/03 and R$ 300,00 on 16/03
//                 TPA02 Google, every city: no spend entered; 1 lead, not paid
//   contractor B  TPB01 Meta: spend 10/03 R$ 77,77; 1 lead, paid R$ 900,00
//   nobody        TPN01 Meta: spend 10/03 R$ 11,11
//
// A, 7 days: TPA01 150,00 ÷ 2 orders = CAC 75,00, ÷ 2 leads = 75,00, 750 ÷ 150 = ROAS 5.
// A, 30 days (15/02–16/03): 190,00 ÷ 2 = 95,00; 750 ÷ 190 = 3,947… → 3,9.

const NOW = new Date("2027-03-16T20:00:00Z");
const SECRET = "Cliente Sigiloso";

const rows = <T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows);
const idOf = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await rows<{ id: string }>(tx, query))[0]!.id;

const personOf = async (tx: DbExecutor, role: Role) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
    )
  )[0]?.id ??
  idOf(
    tx,
    sql`insert into users (name, email, role, status) values ('Pessoa Teste', ${`${role}@test.example`}, ${role}, 'active') returning id`,
  );

let phone = 47_910_000_000;
async function sale(tx: DbExecutor, code: string, cents: number, paidAt: string | null) {
  const clientId = await idOf(
    tx,
    sql`insert into clients (name, phone_e164, city_id, source, campaign_code)
        select ${SECRET}, ${`+55${phone++}`}::text, id, 'other', ${code}::text from cities where slug = 'blumenau' returning id`,
  );
  const leadId = await idOf(
    tx,
    sql`insert into leads (client_id, source, campaign_code, first_message_at)
        values (${clientId}, 'other', ${code}, '2027-03-10T15:00:00Z') returning id`,
  );
  const orderId = await idOf(
    tx,
    sql`insert into orders (client_id, lead_id, city_id, title, status, final_amount_cents, paid_at)
        select ${clientId}::uuid, ${leadId}::uuid, id, 'Cortina na sala', ${paidAt ? "paid" : "awaiting_payment"}::order_status,
               ${cents}::bigint, ${paidAt}::timestamptz
        from cities where slug = 'blumenau' returning id`,
  );
  await rows(
    tx,
    sql`insert into metric_events (ts, stage, channel, campaign_code, lead_id, order_id, source, idempotency_key)
        select '2027-03-10T15:00:00Z'::timestamptz, s::funnel_stage, 'other', ${code}::text, ${leadId}::uuid, ${orderId}::uuid, 'app',
               'c15:' || ${orderId}::text || s
        from unnest(array['dialog_started', 'lead_qualified', 'quote_sent']) as s`,
  );
}

interface Two {
  a: string;
  b: string;
}

async function twoContractors(tx: DbExecutor): Promise<Two> {
  const a = await idOf(
    tx,
    sql`select id from users where role = 'contractor' and 'ads' = any(contractor_work) order by email limit 1`,
  );
  const b = await idOf(
    tx,
    sql`insert into users (name, email, role, status, contractor_work)
        values ('Outro Prestador', 'outro.prestador@test.example', 'contractor', 'active', '{ads}') returning id`,
  );
  const campaign = async (
    code: string,
    name: string,
    channel: string,
    city: string | null,
    contractor: string | null,
    days: Record<string, number>,
  ) => {
    const id = await idOf(
      tx,
      sql`insert into campaigns (code, name, channel, city_id, contractor_id)
          values (${code}, ${name}, ${channel}::campaign_channel, (select id from cities where slug = ${city}), ${contractor}::uuid)
          returning id`,
    );
    for (const [day, cents] of Object.entries(days))
      await rows(
        tx,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source) values (${id}, ${day}, ${cents}, 'manual')`,
      );
  };
  await campaign("TPA01", "Cortinas A", "meta", "blumenau", a, {
    "2027-03-01": 4_000,
    "2027-03-10": 10_000,
    "2027-03-12": 5_000,
  });
  await campaign("TPA02", "Pesquisa A", "google_ads", null, a, {});
  await campaign("TPB01", "Segredo do outro", "meta", "blumenau", b, { "2027-03-10": 7_777 });
  await campaign("TPN01", "Campanha da casa", "meta", "blumenau", null, { "2027-03-10": 1_111 });
  await sale(tx, "TPA01", 45_000, "2027-03-13T13:00:00Z");
  await sale(tx, "TPA01", 30_000, "2027-03-16T13:00:00Z");
  await sale(tx, "TPA02", 20_000, null);
  await sale(tx, "TPB01", 90_000, "2027-03-12T13:00:00Z");
  for (const [who, title] of [
    [a, "Tarefa do A"],
    [b, "Tarefa do B"],
  ] as const)
    await rows(
      tx,
      sql`insert into tasks (title_ru, assignee_id, due_date) values (${title}, ${who}, '2027-03-17')`,
    );
  return { a, b };
}

const inPair = (fn: (tx: DbExecutor, two: Two) => Promise<void>) =>
  inWorld(async (tx) => fn(tx, await twoContractors(tx)));

const contractor = (personId: string) => rowScopeOf({ role: "contractor", personId });

/** Runs `fn` in a savepoint under `scope`. */
const as = <T>(tx: DbExecutor, scope: RowScope, fn: (sp: DbExecutor) => Promise<T>): Promise<T> =>
  tx.transaction(async (sp) => {
    await setRowScope(sp, scope);
    return fn(sp);
  });

/** The PostgreSQL error code of a statement under `scope`, or null when it ran. */
async function codeOf(tx: DbExecutor, scope: RowScope, statement: ReturnType<typeof sql>) {
  try {
    await as(tx, scope, (sp) => sp.execute(statement));
    return null;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ?? "unknown";
  }
}

const codes = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await tx.execute<{ code: string }>(query)).rows.map((r) => r.code);

describe("what the database shows an ads contractor (C-15, BACKEND §3 invariant 6)", () => {
  it("own campaigns and their spend only, whoever asks the tables or the view", () =>
    inPair(async (tx, { a, b }) => {
      const read = (scope: RowScope) =>
        as(tx, scope, async (sp) => ({
          campaigns: await codes(sp, sql`select code from campaigns where code like 'TP%' order by 1`),
          spend: await codes(
            sp,
            sql`select distinct spend_cents::text as code from ad_spend_daily where date >= '2027-01-01' order by 1`,
          ),
          stats: await codes(
            sp,
            sql`select distinct campaign_code as code from reporting.v_contractor_stats where day >= '2027-01-01' order by 1`,
          ),
          foreign: await codes(
            sp,
            sql`select code from campaigns where contractor_id is distinct from ${scope.personId}::uuid`,
          ),
        }));
      expect(await read(contractor(a))).toEqual({
        campaigns: ["TPA01", "TPA02"],
        spend: ["10000", "4000", "5000"],
        stats: ["TPA01", "TPA02"],
        foreign: [],
      });
      expect(await read(contractor(b))).toEqual({
        campaigns: ["TPB01"],
        spend: ["7777"],
        stats: ["TPB01"],
        foreign: [],
      });
      // The owner previews every contractor; a campaign nobody runs is no contractor's result.
      const owner = await read(rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") }));
      expect(owner.campaigns).toEqual(["TPA01", "TPA02", "TPB01", "TPN01"]);
      expect(owner.stats).toEqual(["TPA01", "TPA02", "TPB01"]);
      for (const role of ["manager", "installer", "accountant"] as const) {
        const other = await read(rowScopeOf({ role, personId: await personOf(tx, role) }));
        expect(other.stats, role).toEqual([]);
        expect(other.campaigns.length, role).toBe(role === "manager" ? 4 : 0);
      }
    }));

  it("no client, lead, order or event, and the sums leave the contractor's scope as it was", () =>
    inPair(async (tx, { a }) => {
      await as(tx, contractor(a), async (sp) => {
        const { rows: sums } = await sp.execute<{ n: number }>(
          sql`select count(*)::int as n from reporting.contractor_campaign_results()`,
        );
        expect(sums[0]!.n).toBeGreaterThan(0);
        const { rows: scope } = await sp.execute(
          sql`select current_setting('casaprumo.scope_role') as role, current_setting('casaprumo.scope_user') as person`,
        );
        expect(scope[0]).toEqual({ role: "contractor", person: a });
        for (const table of [
          "clients",
          "leads",
          "orders",
          "quotes",
          "payments",
          "metric_events",
          "ad_csv_columns",
        ]) {
          const { rows: seen } = await sp.execute<{ n: number }>(
            sql.raw(`select count(*)::int as n from ${table}`),
          );
          expect(seen[0]!.n, table).toBe(0);
        }
      });
      // A transaction that names nobody gets no sums either.
      await tx.transaction(async (sp) => {
        await sp.execute(sql`select set_config('casaprumo.scope_role', '', true)`);
        expect(await codes(sp, sql`select campaign_code as code from reporting.v_contractor_stats`)).toEqual(
          [],
        );
      });
    }));

  it("changes nothing: not own campaigns, spend or events", () =>
    inPair(async (tx, { a, b }) => {
      const scope = contractor(a);
      for (const statement of [
        sql`insert into campaigns (code, name, channel, contractor_id) values ('TPX01', 'x', 'meta', ${a}::uuid)`,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source) select id, '2027-03-15', 1, 'manual' from campaigns where code = 'TPA01'`,
        sql`insert into metric_events (ts, stage, campaign_code, source, idempotency_key) values (now(), 'dialog_started', 'TPA01', 'app', 'c15:x')`,
        // Codes are never updated by the app (migration 0045).
        sql`update campaigns set code = 'TPX02'`,
      ])
        expect(await codeOf(tx, scope, statement)).toBe("42501");
      for (const statement of [
        sql`update campaigns set contractor_id = ${a}::uuid`,
        sql`update campaigns set contractor_id = ${b}::uuid where code = 'TPA01'`,
        sql`update ad_spend_daily set spend_cents = 0`,
      ])
        expect((await as(tx, scope, (sp) => sp.execute(statement))).rowCount).toBe(0);
    }));

  it("the contractor's agent reads the same own rows and no other view of channels", () =>
    inPair(async (tx, { a }) => {
      const undo = new Error("undone on purpose");
      /** `runSqlReadonly` changes the role: its transaction is a savepoint undone after the answer. */
      const inside = {
        async transaction<T>(fn: (sp: DbExecutor) => Promise<T>): Promise<T> {
          let out: T | undefined;
          try {
            await tx.transaction(async (sp) => {
              out = await fn(sp);
              throw undo;
            });
          } catch (error) {
            if (error !== undo) throw error;
          }
          return out as T;
        },
      };
      const own = await runSqlReadonly(
        inside,
        a,
        "select campaign_code, sum(spend_cents)::int as spend, sum(paid)::int as paid from reporting.v_contractor_stats where day >= date '2027-01-01' group by 1 order by 1",
      );
      expect(own.rows).toEqual([
        { campaign_code: "TPA01", spend: 19_000, paid: 2 },
        { campaign_code: "TPA02", spend: null, paid: 0 },
      ]);
      for (const query of [
        "select * from reporting.v_channel_performance",
        "select * from campaigns",
        "select * from metric_events",
        "select * from app_funnel_counts(now() - interval '1 year', now())",
      ])
        await expect(runSqlReadonly(inside, a, query), query).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    }));
});

describe("the panel's data (S-25)", () => {
  const load = (tx: DbExecutor, scope: RowScope, contractorId: string | null, period: "7" | "30" = "7") =>
    as(tx, scope, (sp) => loadContractorPanel(sp, scope, { contractorId, period }, NOW));

  it("gives a contractor their own figures, worked out by hand", () =>
    inPair(async (tx, { a }) => {
      const data = await load(tx, contractor(a), null);
      expect(data.choices.map((c) => c.id)).toEqual([a]);
      const { panel, work, spendThrough } = data.shown!;
      expect(work).toEqual(["ads"]);
      expect(panel.contractorId).toBe(a);
      expect(panel.period).toEqual({ from: "2027-03-10", to: "2027-03-16" });
      expect(panel.campaigns.filter((c) => c.code.startsWith("TP"))).toEqual([
        {
          code: "TPA01",
          name: "Cortinas A",
          channel: "meta",
          cityId: "blumenau",
          status: "active",
          spendCents: 15_000,
          leads: 2,
          quotes: 2,
          orders: 2,
          revenueCents: 75_000,
          costPerLeadCents: 7_500,
          cacCents: 7_500,
          roas: 5,
        },
        {
          code: "TPA02",
          name: "Pesquisa A",
          channel: "google_ads",
          cityId: null,
          status: "active",
          spendCents: null,
          leads: 1,
          quotes: 1,
          orders: 0,
          revenueCents: 0,
          costPerLeadCents: null,
          cacCents: null,
          roas: null,
        },
      ]);
      expect(panel.kpis).toEqual({
        spendCents: 15_000,
        leads: 3,
        quotes: 3,
        orders: 2,
        revenueCents: 75_000,
        cacCents: 7_500,
        roas: 5,
      });
      // The demo's Google campaigns have spend up to 06/12.
      expect(spendThrough).toEqual([
        { channel: "meta", date: "2027-03-12" },
        { channel: "google_ads", date: "2026-12-06" },
      ]);
      expect(panel.tasks.map((t) => t.title.ru)).toContain("Tarefa do A");

      const month = (await load(tx, contractor(a), a, "30")).shown!.panel;
      expect(month.period).toEqual({ from: "2027-02-15", to: "2027-03-16" });
      expect(month.kpis).toMatchObject({ spendCents: 19_000, orders: 2, cacCents: 9_500, roas: 3.9 });

      const text = JSON.stringify(data);
      for (const word of ["TPB01", "TPN01", "Segredo", "Tarefa do B", "Outro Prestador", SECRET, "+55"])
        expect(text, word).not.toContain(word);
    }));

  it("refuses another contractor's panel, and every role but the owner and a contractor", () =>
    inPair(async (tx, { a, b }) => {
      await expect(load(tx, contractor(a), b)).rejects.toBeInstanceOf(AccessDenied);
      for (const role of ["manager", "installer", "accountant"] as const) {
        const scope = rowScopeOf({ role, personId: await personOf(tx, role) });
        await expect(
          dbRepositories(tx, scope).contractor.load({ contractorId: a, period: "7" }),
          role,
        ).rejects.toBeInstanceOf(AccessDenied);
      }
      // The sections of the company stay closed to a contractor.
      const repositories = dbRepositories(tx, contractor(a));
      for (const section of ["marketing", "metrics", "orders", "reports"] as const)
        await expect(repositories[section].load(), section).rejects.toBeInstanceOf(AccessDenied);
    }));

  it("lets the owner preview any contractor, with only that one's campaigns and tasks", () =>
    inPair(async (tx, { a, b }) => {
      const owner = rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") });
      const data = await load(tx, owner, b);
      expect(data.choices.map((c) => c.id)).toEqual(expect.arrayContaining([a, b]));
      expect(data.shown!.panel.campaigns.map((c) => c.code)).toEqual(["TPB01"]);
      expect(data.shown!.panel.kpis).toMatchObject({ spendCents: 7_777, orders: 1, cacCents: 7_777 });
      expect(data.shown!.panel.tasks.map((t) => t.title.ru)).toEqual(["Tarefa do B"]);
      // Without a pick: a contractor who runs ads; someone who is no contractor: nobody.
      expect((await load(tx, owner, null)).shown!.work).toContain("ads");
      expect((await load(tx, owner, await personOf(tx, "accountant"))).shown).toBeNull();
    }));

  it("journals «Скачать отчёт» with who took it and whose report it is; the file has own campaigns only", () =>
    inPair(async (tx, { a }) => {
      const fileName = "casa-prumo-contractor-test.csv";
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: a,
        actorRole: "contractor",
      });
      const request = {
        section: "marketing",
        entityType: "contractor_report",
        fileName,
        format: "csv",
        filters: { contractorId: a, city: "all" },
      } as const;
      const file = await auditedExport(tx, context, request, async (sp) =>
        contractorReportFile(
          await dbRepositories(sp, contractor(a)).contractor.load({ contractorId: a, period: "7" }),
          "all",
          "ru",
        )!,
      );
      expect(file.content).toContain("TPA01;Cortinas A;Meta Ads");
      for (const word of ["TPB01", "TPN01", SECRET]) expect(file.content, word).not.toContain(word);
      const [entry] = await rows<{ actor_id: string; actor_role: string; section: string; diff: unknown }>(
        tx,
        sql`select actor_id, actor_role, section, diff from audit_events where entity_id = ${fileName} and action = 'export'`,
      );
      expect(entry).toMatchObject({
        actor_id: a,
        actor_role: "contractor",
        section: "marketing",
        diff: { after: { rows: file.rowCount, filters: { contractorId: a } } },
      });
    }));

  it("Goals keeps the company's funnel totals for a contractor, without the events", () =>
    inPair(async (tx, { a }) => {
      const funnel = async (scope: RowScope) =>
        (await dbRepositories(tx, scope).goals.load()).overview.sprintFunnel;
      const owner = await funnel(rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") }));
      expect(owner.contacts).toBeGreaterThan(0);
      expect(await funnel(contractor(a))).toEqual(owner);
    }));
});
