import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { financePeriods } from "@/demo/finance";
import { byCategory, pnlTotals } from "@/features/finance/logic";
import { payoutTotals } from "@/features/finance/payouts";
import type { Report, ReportSpec } from "@/features/reports/builder-logic";
import { reportDetail, reportFor } from "@/features/reports/report-access";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import { auditedExport } from "@/server/audit/export";
import { printedReport } from "@/server/exports/report";
import { payInstallerPayout } from "@/server/payouts/payouts";
import { dbRepositories } from "@/server/repositories/db";
import { loadReportCalendar, loadReportSources } from "@/server/repositories/db/reports";
import { asOwner, inWorld } from "../installer/world";

// C-18 on a real PostgreSQL, as the app role with row-level security: the report builder gives the
// figures of the screens, worked out by hand for a week of March 2027 (the demo set has nothing there),
// and the accountant gets nothing that their own screens keep from them.
//
// Ad spend 10–16/03/2027:
//   TRA01 Meta, Blumenau, contractor     10/03 R$ 100,00 + 12/03 R$ 50,00 = R$ 150,00
//   TRB01 Google, every city, no contractor 16/03 R$ 30,00
// Orders paid:
//   450,00 (TRA01, Blumenau, installers A and B) + 300,00 (TRA01, Blumenau, A) + 600,00 (referral, BC, B)
//   = 3 orders, R$ 1.350,00
// CAC: Meta 150,00 ÷ 2 = 75,00; all 180,00 ÷ 3 = 60,00. ROAS: Meta 750 ÷ 150 = 5; all 1.350 ÷ 180 = 7,5.

const RANGE = { from: "2027-03-10", to: "2027-03-16" };
const MARCH = { from: "2027-03-01", to: "2027-03-31" };
const NOW = new Date("2027-04-02T15:00:00Z");

const rows = <T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows);
const idOf = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await rows<{ id: string }>(tx, query))[0]!.id;

let phone = 47_910_000_000;

async function sale(
  tx: DbExecutor,
  o: { source: string; code?: string; city: string; cents: number; paidAt: string; team: string[] },
) {
  const client = await idOf(
    tx,
    sql`insert into clients (name, phone_e164, city_id, source, campaign_code)
        select 'Cliente Teste', ${`+55${phone++}`}::text, id, ${o.source}::lead_source, ${o.code ?? null}::text
        from cities where slug = ${o.city} returning id`,
  );
  const order = await idOf(
    tx,
    sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at)
        select ${client}::uuid, id, 'Cortina na sala', 'paid'::order_status, ${o.cents}::bigint, ${o.paidAt}::timestamptz
        from cities where slug = ${o.city} returning id`,
  );
  for (const user of o.team)
    await rows(
      tx,
      sql`insert into order_installers (order_id, user_id, share_bp)
          values (${order}, ${user}, ${10_000 / o.team.length})`,
    );
}

async function week(tx: DbExecutor, installerA: string, installerB: string) {
  const contractor = await idOf(
    tx,
    sql`insert into users (name, email, role, status, contractor_work)
        values ('Prestador Teste', 'prestador.c18@test.example', 'contractor', 'active', array['ads']::contractor_work[])
        returning id`,
  );
  const campaign = async (
    code: string,
    channel: string,
    city: string | null,
    runBy: string | null,
    days: Record<string, number>,
  ) => {
    const id = await idOf(
      tx,
      sql`insert into campaigns (code, name, channel, city_id, contractor_id)
          values (${code}, 'Teste C-18', ${channel}::campaign_channel,
                  (select id from cities where slug = ${city}::text), ${runBy}::uuid) returning id`,
    );
    for (const [day, cents] of Object.entries(days))
      await rows(
        tx,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source) values (${id}, ${day}, ${cents}, 'manual')`,
      );
  };
  await campaign("TRA01", "meta", "blumenau", contractor, {
    "2027-03-09": 99_900,
    "2027-03-10": 10_000,
    "2027-03-12": 5_000,
  });
  await campaign("TRB01", "google_ads", null, null, { "2027-03-16": 3_000 });

  const ad = { source: "ig_ads", code: "TRA01", city: "blumenau" };
  await sale(tx, { ...ad, cents: 45_000, paidAt: "2027-03-13T02:30:00Z", team: [installerA, installerB] });
  await sale(tx, { ...ad, cents: 30_000, paidAt: "2027-03-16T13:00:00Z", team: [installerA] });
  await sale(tx, {
    source: "referral",
    city: "balneario-camboriu",
    cents: 60_000,
    paidAt: "2027-03-14T13:00:00Z",
    team: [installerB],
  });
  // The day before the week.
  await sale(tx, { ...ad, cents: 80_000, paidAt: "2027-03-10T02:59:00Z", team: [installerA] });

  // March's pay of A, still due, and February's, paid on 15/03.
  await rows(
    tx,
    sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents)
        values (${installerA}, '2027-03-01', '2027-03-31', '2027-04-05', 41000)`,
  );
  const february = await idOf(
    tx,
    sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents, status, paid_at, method)
        values (${installerA}, '2027-02-01', '2027-02-28', '2027-03-05', 25000, 'paid', '2027-03-15T15:00:00Z', 'pix')
        returning id`,
  );
  await rows(
    tx,
    sql`insert into ledger_entries (type, category, amount_cents, date, method, description, payout_id, person_id)
        values ('expense', 'payouts', 25000, '2027-03-15', 'pix', 'Repasse de fevereiro', ${february}, ${installerA})`,
  );
}

const personOf = async (tx: DbExecutor, role: "owner" | "manager" | "accountant") =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
    )
  )[0]?.id ??
  idOf(
    tx,
    sql`insert into users (name, email, role, status) values ('Pessoa Teste', ${`${role}.c18@test.example`}, ${role}, 'active') returning id`,
  );

/** The report as the reader's request builds it: under their row scope, with their columns. */
async function build(
  tx: DbExecutor,
  role: "owner" | "accountant",
  spec: Pick<ReportSpec, "type" | "range"> & Partial<ReportSpec>,
): Promise<Report> {
  const personId = await personOf(tx, role);
  const full: ReportSpec = { period: "custom", city: "all", ...spec };
  const sources = await withRowScope(tx, rowScopeOf({ role, personId }), (sp) =>
    loadReportSources(sp, full, reportDetail(role), NOW),
  );
  return reportFor(role, full, sources)!;
}

const cells = (r: Report, id: string) => r.rows.find((x) => x.id === id)?.cells;

describe("report builder on the database (C-18)", () => {
  it("ads: the spend, orders, CAC and ROAS worked out by hand, for all cities and for one", async () => {
    await inWorld(async (tx, { installerA, installerB }) => {
      await week(tx, installerA, installerB);
      const all = await build(tx, "owner", { type: "ads", range: RANGE });
      expect(cells(all, "metaWhatsapp")).toMatchObject({ spend: 15_000, orders: 2, cac: 7_500, roas: 5 });
      expect(cells(all, "googleAds")).toMatchObject({ spend: 3_000, orders: 0, cac: null, roas: 0 });
      expect(cells(all, "referrals")).toMatchObject({ spend: null, orders: 1, revenue: 60_000, cac: null });
      expect(all.totals).toMatchObject({ spend: 18_000, orders: 3, revenue: 135_000, cac: 6_000, roas: 7.5 });
      expect(all.notes).toContainEqual({ id: "spendLate", date: "2027-03-12" });

      // Google's campaign runs in every city, so Blumenau's own CAC over all channels is not known.
      const blumenau = await build(tx, "owner", { type: "ads", range: RANGE, city: "blumenau" });
      expect(cells(blumenau, "metaWhatsapp")).toMatchObject({ spend: 15_000, orders: 2, cac: 7_500 });
      expect(blumenau.totals).toMatchObject({ spend: 15_000, orders: 2, revenue: 75_000, cac: null });
      expect(blumenau.notes.map((n) => n.id)).toContain("sharedSpend");
    });
  });

  it("contractors: only the campaigns that a contractor runs", async () => {
    await inWorld(async (tx, { installerA, installerB }) => {
      await week(tx, installerA, installerB);
      const r = await build(tx, "owner", { type: "contractors", range: RANGE });
      expect(cells(r, "TRA01")).toMatchObject({ spend: 15_000, orders: 2, revenue: 75_000, cac: 7_500 });
      expect(cells(r, "TRB01")).toBeUndefined();
      expect(cells(r, "TRA01")!.contractor).toMatchObject({ value: { ru: "Prestador Teste" } });
      const bc = await build(tx, "owner", { type: "contractors", range: RANGE, city: "balneario-camboriu" });
      expect(cells(bc, "TRA01")).toBeUndefined();
    });
  });

  it("installers: orders of the team, the month's pay as on Выплаты, and the money paid out", async () => {
    await inWorld(async (tx, { installerA, installerB }) => {
      await week(tx, installerA, installerB);
      const r = await build(tx, "owner", { type: "installers", range: MARCH });
      expect(cells(r, installerA)).toMatchObject({
        orders: 3,
        revenue: 155_000,
        accrued: 41_000,
        paidOut: 25_000,
      });
      expect(cells(r, installerB)).toMatchObject({ orders: 2, revenue: 105_000, accrued: 0, paidOut: 0 });
      // The order of both counts once: 450 + 300 + 600 + 800.
      expect(r.totals).toMatchObject({ orders: 4, revenue: 215_000, accrued: 41_000, paidOut: 25_000 });

      const part = await build(tx, "owner", { type: "installers", range: RANGE });
      expect(part.columns.map((c) => c.id)).not.toContain("accrued");
      expect(part.totals).toMatchObject({ orders: 3, revenue: 135_000, paidOut: 25_000 });

      // The accountant: the pay, not whose orders brought what.
      const pay = await build(tx, "accountant", { type: "installers", range: MARCH });
      expect(pay.rows.map((x) => Object.keys(x.cells).sort())).toEqual([["accrued", "paidOut", "person"]]);
      expect(pay.totals).toMatchObject({ accrued: 41_000, paidOut: 25_000 });
    });
  });

  it("a payout for work in two cities: whole on its own line in each city, outside the city's total", async () => {
    await inWorld(async (tx, { installerA, installerB }) => {
      await week(tx, installerA, installerB);
      const owner = await personOf(tx, "owner");
      // B's March: one order in each city, paid through «Выплаты» on 02/04 (10% of 225,00 + 600,00 = 82,50).
      const payout = await idOf(
        tx,
        sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents)
            values (${installerB}, '2027-03-01', '2027-03-31', '2027-04-05', 8250) returning id`,
      );
      await rows(
        tx,
        sql`insert into payout_accruals (payout_id, order_id, user_id, base_cents, rate_bp, amount_cents)
            select ${payout}::uuid, o.id, oi.user_id, o.final_amount_cents, oi.share_bp / 10,
                   o.final_amount_cents * oi.share_bp / 100000
            from orders o join order_installers oi on oi.order_id = o.id
            where oi.user_id = ${installerB} and o.paid_at >= '2027-03-01' and o.paid_at < '2027-04-01'`,
      );
      await withAudit(
        tx,
        { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
        (inner, audit) =>
          payInstallerPayout(
            inner,
            audit,
            owner,
            { payoutId: payout, expectedAmountCents: 8_250, method: "pix", paidOn: "2027-04-02" },
            NOW,
          ),
      );

      const range = { from: "2027-03-10", to: "2027-04-02" };
      const all = await build(tx, "owner", { type: "installers", range });
      expect(cells(all, installerB)!.paidOut).toBe(8_250);
      // February's pay of A has no city either.
      expect(all.totals.paidOut).toBe(33_250);
      for (const city of ["blumenau", "balneario-camboriu"] as const) {
        const r = await build(tx, "owner", { type: "installers", range, city });
        expect(cells(r, installerB), city).toMatchObject({ orders: 1, paidOut: null });
        expect(cells(r, `${installerB}-no-city`)!.paidOut, city).toBe(8_250);
        expect(cells(r, `${installerA}-no-city`)!.paidOut, city).toBe(25_000);
        expect(r.totals.paidOut, city).toBe(0);
        // The P&L of the city leaves the same money out.
        const pnl = await build(tx, "owner", { type: "pnl", range, city });
        expect(cells(pnl, "expense-payouts"), city).toBeUndefined();
        expect(pnl.outside?.find((x) => x.id === "payoutsNoCity")?.cells.amount, city).toBe(33_250);
      }
      const pnl = await build(tx, "owner", { type: "pnl", range });
      expect(cells(pnl, "expense-payouts")!.amount).toBe(33_250);
    });
  });

  it("orders and money: the figures of Finance, the same for the owner and the accountant", async () => {
    await inWorld(async (tx) => {
      const personId = await personOf(tx, "owner");
      const finance = await dbRepositories(tx, { role: "owner", personId }).finance.load();
      const range = financePeriods.sprint;
      for (const role of ["owner", "accountant"] as const) {
        const pnl = await build(tx, role, { type: "pnl", range });
        const totals = pnlTotals(finance.ledger, range);
        expect(totals.incomeCents).toBeGreaterThan(0);
        expect(pnl.totals.amount, role).toBe(totals.profitCents);
        expect(cells(pnl, "revenue")!.amount, role).toBe(totals.incomeCents);
        for (const l of byCategory(finance.ledger, "expense", range))
          expect(cells(pnl, `expense-${l.category}`)!.amount, `${role} ${l.category}`).toBe(l.amountCents);
        const channels = await build(tx, role, { type: "channels", range });
        expect(channels.totals, role).toMatchObject({
          income: totals.incomeCents,
          result: totals.profitCents,
        });

        const paid = finance.orders.filter(
          (o) => o.status === "paid" && o.paidAt! >= range.from && o.paidAt! <= range.to,
        );
        const orders = await build(tx, role, { type: "orders", range });
        expect(orders.rows, role).toHaveLength(paid.length);
        expect(orders.totals.amount, role).toBe(paid.reduce((n, o) => n + o.amountCents!, 0));
        expect(
          orders.columns.some((c) => c.id === "source"),
          role,
        ).toBe(role === "owner");
      }
      // A whole month's accrued pay is what Выплаты shows for it.
      const december = { from: "2026-12-01", to: "2026-12-31" };
      const pay = await build(tx, "accountant", { type: "installers", range: december });
      const month = payoutTotals(finance.payouts.filter((p) => p.period.from === december.from));
      expect(pay.totals.accrued).toBe(month.dueCents + month.paidCents);
    });
  });

  it("refuses before reading: ad reports to the accountant, every report to the other roles", async () => {
    await inWorld(async (tx) => {
      // Both people exist before the first request: in the accountant's scope nobody can be added.
      const accountantId = await personOf(tx, "accountant");
      const managerId = await personOf(tx, "manager");
      const accountant = dbRepositories(tx, { role: "accountant", personId: accountantId });
      for (const type of ["ads", "contractors"] as const)
        await expect(accountant.reports.load({ type, range: RANGE })).rejects.toBeInstanceOf(AccessDenied);
      await expect(accountant.reports.load({ type: "pnl", range: RANGE })).resolves.toMatchObject({
        channels: [],
        campaigns: [],
        team: [],
      });
      const manager = dbRepositories(tx, { role: "manager", personId: managerId });
      await expect(manager.reports.load({ type: "pnl", range: RANGE })).rejects.toBeInstanceOf(AccessDenied);
    });
  });

  it("offers the Finance periods and the month before", async () => {
    await inWorld(async (tx) => {
      const personId = await personOf(tx, "accountant");
      const calendar = await withRowScope(tx, rowScopeOf({ role: "accountant", personId }), (sp) =>
        loadReportCalendar(sp, NOW),
      );
      expect(calendar).toMatchObject({
        today: "2027-04-02",
        adWeekOnly: false,
        periods: {
          week: { from: "2027-03-22", to: "2027-03-28" },
          month: { from: "2027-04-01", to: "2027-04-02" },
          lastMonth: MARCH,
        },
      });
    });
  });

  it("a printed report leaves an export line that names the report, its days and the reader", async () => {
    await inWorld(async (tx) => {
      const personId = await personOf(tx, "accountant");
      const spec: ReportSpec = { type: "pnl", period: "sprint", range: financePeriods.sprint, city: "all" };
      const fileName = "casa-prumo-pnl-c18-test.pdf";
      const file = await auditedExport(
        tx,
        auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
          actorType: "user",
          actorId: personId,
          actorRole: "accountant",
        }),
        {
          section: "reports",
          entityType: "report",
          fileName,
          format: "pdf",
          filters: { type: spec.type, ...spec.range },
        },
        async (inner) =>
          printedReport(
            await dbRepositories(inner, { role: "accountant", personId }).reports.load(spec),
            "accountant",
            spec,
          )!,
      );
      expect(file.content.report.totals.amount).not.toBe(0);
      const [entry] = await rows<{ action: string; actor_id: string; diff: unknown }>(
        tx,
        sql`select action, actor_id, diff from audit_events where entity_id = ${fileName}`,
      );
      expect(entry).toMatchObject({
        action: "export",
        actor_id: personId,
        diff: {
          after: { format: "pdf", rows: file.rowCount, filters: { type: "pnl", ...financePeriods.sprint } },
        },
      });
    });
  });
});
