import { eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { ledgerEntries as demoLedger, payouts as demoPayouts } from "@/demo/finance";
import { scheduledJobs } from "@/demo/jobs";
import { clients as demoClients, orders as demoOrders } from "@/demo/orders";
import { auditContextFromRequest, auditedExport, type DbExecutor } from "@/server/audit";
import { clientDataFile } from "@/server/exports/client-data";
import { ledgerFile, packageFile } from "@/server/exports/finance";
import { reportFile } from "@/server/exports/report";
import { sumCents } from "@/lib/money";
import { objectives as demoObjectives } from "@/demo/goals";
import { krScoreBp, objectiveScoreBp } from "@/features/goals/scoring";
import { weekTasks as demoWeekTasks } from "@/demo/goals-week";
import { partners as demoPartners } from "@/demo/partners";
import { toolRecords as demoTools } from "@/demo/stock";
import { setRowScope, systemScope } from "@/server/access/rows";
import { dbRepositories } from "@/server/repositories/db";
import { demoRepositories } from "@/server/repositories/demo";
import { loadGoalsData } from "@/server/repositories/db/goals";
import { loadMetricsData } from "@/server/repositories/db/metrics";
import { mailingLog as demoMailingLog, mailingTemplates as demoMailingTemplates } from "@/demo/mailing";
import { loadPartnersData } from "@/server/repositories/db/partners";
import { loadTeamData } from "@/server/repositories/db/team";
import { databaseUrl } from "../db/helpers";
import { services as demoServices, priceSteps as demoSteps } from "@/demo/pricing";
import { loadPriceList } from "@/server/repositories/db/pricing";
import { cities as demoCities, company } from "@/demo/company";
import type { City } from "@/demo/types";
import { demoFinanceCalendar } from "@/features/finance/data";
import { cashBalance, pnlTotals } from "@/features/finance/logic";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { OPENING_CASH_KEY } from "@/server/repositories/db/finance-settings";
import { loadOrdersKpi } from "@/server/repositories/db/orders-kpi";
import { demoOrdersKpi } from "@/features/orders/kpi";

// B-06a on a real PostgreSQL: the database repositories read the demo seed
// back in the shapes the Phase A screens use, and an export writes its
// journal line. Each test empties the tables, seeds the demo set and rolls back.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

/** Runs `fn` on a freshly seeded database inside a transaction that is always rolled back. */
async function seeded(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

describe("database repositories", () => {
  it("read Orders and Clients as the board shows them", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx, systemScope).orders.load();
      const fernanda = data.clients.find((c) => c.firstName === "Fernanda");
      expect(fernanda).toBeDefined();
      expect(fernanda!.phoneMasked).toMatch(/^\+55 \d{2} 9····-\d{4}$/);

      // Every demo board order is there, in the same column.
      for (const demo of demoOrders) {
        const row = data.orders.find((o) => o.number === demo.number);
        expect(row, demo.number).toBeDefined();
        expect(row!.status, demo.number).toBe(demo.status);
      }
      expect(data.defaultOrderNumber).not.toBeNull();
      expect(data.people.some((p) => p.role === "installer")).toBe(true);
      expect(Object.keys(data.clientProfiles)).toContain(fernanda!.id);
    }));

  it("read the week's jobs with their installers", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx, systemScope).jobs.load();
      expect(data.jobs).toHaveLength(scheduledJobs.length);
      const installers = new Set(data.people.filter((p) => p.role === "installer").map((p) => p.id));
      for (const job of data.jobs) expect(installers.has(job.installerId), job.orderNumber).toBe(true);
      expect(new Set(data.jobs.map((j) => j.orderNumber))).toEqual(
        new Set(scheduledJobs.map((j) => j.orderNumber)),
      );
      // MAP-3: the map's points and what the navigator looks for, the same as in the demo.
      const demo = await demoRepositories.jobs.load();
      for (const job of demo.jobs) {
        const stored = data.jobs.find((j) => j.orderNumber === job.orderNumber);
        if (job.point)
          expect(stored, job.orderNumber).toMatchObject({ point: job.point, target: job.target });
        else expect(stored?.point, job.orderNumber).toBeNull();
      }
    }));

  it("open a quote with its saved draft, and none for an unknown order", () =>
    seeded(async (tx) => {
      const quotes = dbRepositories(tx, systemScope).quotes;
      expect(await quotes.ids()).toContain("0151");
      const source = await quotes.load("0151");
      expect(source?.client.firstName).toBe("Patrícia");
      expect(source?.saved?.items).toHaveLength(2);
      expect(await quotes.load("9999")).toBeNull();
      expect(await quotes.load("drop table")).toBeNull();
    }));

  it("journal a client data export in the same transaction as the file", () =>
    seeded(async (tx) => {
      const repositories = dbRepositories(tx, systemScope);
      const { clients } = await repositories.orders.load();
      const fernanda = clients.find((c) => c.firstName === "Fernanda")!;
      const fileName = `casa-prumo-client-${fernanda.id}-2026-12-07.json`;
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: null,
        actorRole: null,
      });
      const file = await auditedExport(
        tx,
        context,
        { section: "orders", entityType: "client_data", fileName, format: "json" },
        async (inner) =>
          clientDataFile(
            await dbRepositories(inner, systemScope).orders.load(),
            fernanda.id,
            "2026-12-07",
            "db",
          )!,
      );
      expect(JSON.parse(file.content)).toMatchObject({
        client: { name: "Fernanda" },
        note: "Casa Prumo · LGPD art. 18",
      });

      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.entityId, fileName));
      expect(entry).toMatchObject({ action: "export", section: "orders", entityType: "client_data" });
      expect(entry.summaryRu).toContain(fileName);
    }));

  it("read the Orders KPI: leads since Monday, the sprint's start and the bound KR targets", () =>
    seeded(async (tx) => {
      const now = new Date("2026-12-07T20:42:00Z");
      const kpi = await loadOrdersKpi(tx, now);
      expect(kpi).toMatchObject({
        now: "2026-12-07T17:42:00-03:00",
        today: "2026-12-07",
        sprintStart: company.sprint.startDate,
        targets: demoOrdersKpi.targets,
      });
      const before = kpi.leadsThisWeek;
      const [client] = await tx.select({ id: schema.clients.id }).from(schema.clients).limit(1);
      await tx.insert(schema.leads).values([
        // Monday 00:30 in São Paulo counts; Sunday 23:30 is last week; last Monday's match counts against it.
        { clientId: client.id, source: "site", firstMessageAt: new Date("2026-12-07T03:30:00Z") },
        { clientId: client.id, source: "site", firstMessageAt: new Date("2026-12-07T02:30:00Z") },
      ]);
      const after = (await loadOrdersKpi(tx, now)).leadsThisWeek;
      expect(after.count).toBe(before.count + 1);
      expect(after.changeVsLastWeek).toBe(before.changeVsLastWeek + 1);
    }));

  it("read the Finance calendar: today, periods, the opening cash setting and the tax rule", () =>
    seeded(async (tx) => {
      // Mon 07/12/2026 17:42 in São Paulo, the demo's clock: the same calendar as the demo set.
      const now = new Date("2026-12-07T20:42:00Z");
      const { calendar, ledger } = await loadFinanceData(tx, now);
      expect(calendar).toEqual({ ...demoFinanceCalendar, now: "2026-12-07T17:42:00-03:00" });
      expect(cashBalance(calendar.openingCash.cents, ledger, calendar.today)).toBe(
        cashBalance(demoFinanceCalendar.openingCash.cents, demoLedger, company.today),
      );

      // A newer version of the setting applies from its moment; a broken one stops the page.
      await tx.insert(schema.settings).values({
        key: OPENING_CASH_KEY,
        value: { cents: 100_000, on: "2026-12-01" },
        version: 2,
        effectiveFrom: new Date("2026-12-07T12:00:00Z"),
      });
      expect((await loadFinanceData(tx, now)).calendar.openingCash).toEqual({
        cents: 100_000,
        on: "2026-12-01",
        stored: true,
      });
      expect((await loadFinanceData(tx, new Date("2026-12-07T11:00:00Z"))).calendar.openingCash.cents).toBe(
        demoFinanceCalendar.openingCash.cents,
      );
      await tx.insert(schema.settings).values({
        key: OPENING_CASH_KEY,
        value: { cents: "lots" },
        version: 3,
        effectiveFrom: new Date("2026-12-07T13:00:00Z"),
      });
      await expect(loadFinanceData(tx, now)).rejects.toThrow(/finance.opening_cash/);
    }));

  it("read Finance: the ledger with its order links, payouts and package months", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx, systemScope).finance.load();
      expect(data.ledger).toHaveLength(demoLedger.length);
      // Same money per type and per order as the demo set.
      for (const type of ["income", "expense", "investment"] as const) {
        const cents = (list: readonly { type: string; amountCents: number }[]) =>
          sumCents(list.filter((e) => e.type === type).map((e) => e.amountCents));
        expect(cents(data.ledger), type).toBe(cents(demoLedger));
      }
      const byOrder = (list: readonly { orderNumber?: string }[]) =>
        list.map((e) => e.orderNumber ?? "").sort();
      expect(byOrder(data.ledger)).toEqual(byOrder(demoLedger));
      const people = new Set(data.people.map((p) => p.id));
      for (const e of data.ledger) if (e.personId) expect(people.has(e.personId)).toBe(true);

      expect(data.payouts).toHaveLength(demoPayouts.length);
      expect(data.payouts[0]).toMatchObject({
        accruedCents: demoPayouts[0].accruedCents,
        dueDate: demoPayouts[0].dueDate,
        status: "due",
      });
      expect(data.payModels.map((m) => m.type)).toEqual(["pct_of_job"]);
      expect(data.unmatchedPix).toEqual([]);
      expect(data.accountantPackages.map((p) => p.month)).toEqual(["2026-11", "2026-12"]);
      expect(data.orders.length).toBeGreaterThan(0);
    }));

  it("read Goals: the sprint's objectives, KRs and the week's tasks", () =>
    seeded(async (tx) => {
      // Mon 07/12/2026 17:42 in São Paulo, the demo's clock.
      const data = await loadGoalsData(tx, systemScope, new Date("2026-12-07T20:42:00Z"));
      expect(data.week).toEqual({ from: "2026-12-07", to: "2026-12-13" });
      expect(data.planner).toBeNull();
      expect(data.objectives.map((o) => o.title)).toEqual(demoObjectives.map((o) => o.title));
      // B-28: KRs bound to a metric are counted from the seeded data, the others keep their values;
      // every score is computed from the values shown.
      const shown = data.objectives.flatMap((o) => o.keyResults);
      const demo = demoObjectives.flatMap((o) => o.keyResults);
      expect(shown.map((kr) => [kr.unit, kr.target])).toEqual(demo.map((kr) => [kr.unit, kr.target]));
      shown.forEach((kr, i) => {
        if (!kr.bound) expect(kr.current).toBe(demo[i]!.current);
      });
      const [paid] = (
        await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from orders where status = 'paid' and deleted_at is null
              and paid_at >= '2026-11-26T00:00:00-03:00' and paid_at <= '2026-12-07T20:42:00Z'`,
        )
      ).rows;
      expect(shown[0]).toMatchObject({ bound: true, current: paid!.n });
      for (const o of data.objectives) {
        const scores = o.keyResults.map((kr) =>
          krScoreBp(
            kr.unit,
            kr.unit === "percent" ? kr.current * 100 : kr.current,
            kr.unit === "percent" ? kr.target * 100 : kr.target,
          ),
        );
        expect(o.score).toBe((objectiveScoreBp(scores) ?? 0) / 10_000);
      }

      expect(data.weekTasks.map((t) => t.title)).toEqual(demoWeekTasks.map((t) => t.title));
      const krIds = new Set(data.objectives.flatMap((o) => o.keyResults.map((kr) => kr.id)));
      const people = new Set(data.people.map((p) => p.id));
      for (const task of data.weekTasks) {
        expect(krIds.has(task.krId)).toBe(true);
        expect(people.has(task.assigneeId)).toBe(true);
        expect(data.krShortLabels[task.krId]?.ru).toBeTruthy();
        expect(data.assigneeLines[task.assigneeId]?.ru).toContain(" · ");
      }
    }));

  it("read the Goals overview: sprint day, city stages, the week's money and the funnel line", () =>
    seeded(async (tx) => {
      const now = new Date("2026-12-07T20:42:00Z");
      const { overview, objectives } = await loadGoalsData(tx, systemScope, now);
      expect(overview.sprint).toEqual(company.sprint);
      const stageOf = (list: readonly City[]) =>
        Object.fromEntries(list.map((c) => [c.id, c.launchConditionKey ?? c.status]));
      expect(stageOf(overview.cities)).toEqual(stageOf(demoCities));

      const week = { from: "2026-11-30", to: "2026-12-06" };
      const totals = pnlTotals(demoLedger, week);
      expect(overview.financeWeek).toEqual({
        ...week,
        revenueCents: totals.incomeCents,
        costsCents: totals.expenseCents,
      });
      expect(overview.sprintProfitCents).toBe(
        pnlTotals(demoLedger, { from: "2026-11-26", to: "2026-12-07" }).profitCents,
      );

      // The line goes under the objective of the sprint's OMTM KR; events count from the sprint's first day.
      const funnelObjective = objectives.find((o) => o.id === overview.funnelObjectiveId);
      expect(funnelObjective?.title).toEqual(demoObjectives.find((o) => o.id === "o2")!.title);
      // The seed writes the funnel its leads and orders show (B-34); the line counts only the stream.
      expect(overview.sprintFunnel).toEqual({ contacts: 25, agreedQuotes: 21 });
      await tx.delete(schema.metricEvents);
      expect((await loadGoalsData(tx, systemScope, now)).overview.sprintFunnel).toEqual({
        contacts: 0,
        agreedQuotes: 0,
      });
      const [order] = await tx.select({ id: schema.orders.id }).from(schema.orders).limit(1);
      await tx.insert(schema.metricEvents).values([
        { stage: "dialog_started", ts: new Date("2026-11-26T03:30:00Z"), source: "bot" },
        { stage: "dialog_started", ts: new Date("2026-11-26T02:30:00Z"), source: "bot" },
        { stage: "quote_accepted", ts: new Date("2026-12-07T12:00:00Z"), source: "app", orderId: order.id },
      ]);
      expect((await loadGoalsData(tx, systemScope, now)).overview.sprintFunnel).toEqual({
        contacts: 1,
        agreedQuotes: 1,
      });
    }));

  it("read Team: everyone, the installer's month and the tools held", () =>
    seeded(async (tx) => {
      const data = await loadTeamData(tx, new Date("2026-12-07T20:42:00Z"));
      expect(data.members.map((m) => m.personId)).toEqual(data.people.map((p) => p.id));
      const installer = data.people.find((p) => p.role === "installer")!;
      const member = data.members.find((m) => m.personId === installer.id)!;
      expect(member.status).toBe("active");
      expect(member.stats?.jobsDone).toBeGreaterThan(0);
      expect(member.stats?.revenueCents).toBeGreaterThan(0);
      expect(member.stats!.onTimeJobs).toBeLessThanOrEqual(member.stats!.jobsDone);
      for (const m of data.members) if (m.stats) expect(m.personId).toBe(installer.id);
      expect(data.payModels.map((m) => m.personId)).toEqual([installer.id]);
      expect(data.tools.map((t) => t.serial)).toEqual(demoTools.map((t) => t.serial));
      const held = (list: readonly { issuedTo: string | null; returnedAt: string | null }[]) =>
        list.filter((t) => t.issuedTo !== null && t.returnedAt === null).length;
      expect(held(data.tools)).toBe(held(demoTools));
    }));

  it("read Partners: terms, the clients they brought and the KR target", () =>
    seeded(async (tx) => {
      const data = await loadPartnersData(tx, new Date("2026-12-07T20:42:00Z"), { rates: true });
      // Added in one statement, so listed by name.
      const byName = <T extends { name: string }>(list: readonly T[]) =>
        [...list].sort((a, b) => a.name.localeCompare(b.name));
      const terms = (list: readonly (typeof data.partners)[number][]) =>
        byName(list).map((p) => [p.name, p.type, p.status, p.cityId, p.contract?.commissionBp ?? null]);
      expect(terms(data.partners)).toEqual(terms(demoPartners));
      expect(data.partnersTarget).toBe(5);
      const clients = new Set(data.clients.map((c) => c.id));
      const partners = new Set(data.partners.map((p) => p.id));
      expect(Object.keys(data.clientPartner).length).toBeGreaterThan(0);
      for (const [client, partner] of Object.entries(data.clientPartner)) {
        expect(clients.has(client)).toBe(true);
        expect(partners.has(partner)).toBe(true);
      }
    }));

  it("read Mailing: the marketing templates and the send log of the queue", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx, systemScope).mailing.load();
      const byCode = <T extends { code: string }>(list: readonly T[]) =>
        [...list].sort((a, b) => a.code.localeCompare(b.code));
      // Follow-up templates are not marketing, so they stay off the screen.
      // The database adds each row's id (B-35b), which the demo set has not.
      expect(data.templates.every((t) => /^[0-9a-f-]{36}$/.test(t.id ?? ""))).toBe(true);
      expect(byCode(data.templates).map((t) => ({ ...t, id: undefined }))).toEqual(
        byCode(demoMailingTemplates),
      );
      expect(data.archived).toEqual([]);
      const nameOf = new Map(data.clients.map((c) => [c.id, c.firstName]));
      const demoNameOf = new Map(demoClients.map((c) => [c.id, c.firstName]));
      expect(data.log.map((e) => [e.at, e.templateCode, e.status, nameOf.get(e.clientId)])).toEqual(
        demoMailingLog.map((e) => [e.at, e.templateCode, e.status, demoNameOf.get(e.clientId)]),
      );
      expect(data.clients.length).toBeGreaterThan(0);
      expect(Object.keys(data.clientRecords)).toHaveLength(data.clients.length);
    }));

  it("read Metrics: the 7-day funnel from the event stream", () =>
    seeded(async (tx) => {
      const now = new Date("2026-12-07T20:00:00Z");
      // The channels come from a reporting view, which applies the reader's row scope (C-07).
      await setRowScope(tx, systemScope);
      // The seed writes the funnel its leads and orders show (B-34); the screen counts only the stream.
      expect((await loadMetricsData(tx, now)).funnel).toEqual({
        dialogs: 10,
        leads: 10,
        quotes: 7,
        agreed: 9,
        paid: 5,
        reviews: 1,
      });
      // The OMTM card is counted from the same stream (B-34b).
      const seededData = await loadMetricsData(tx, now);
      expect(seededData.omtm).toEqual({
        agreed: 9,
        leads: 10,
        targetPercent: 25,
        alertBelowPercent: 20,
        changeVsLastWeekPp: 23,
      });
      expect(seededData.omtmTrend.map((p) => p.percent)).toEqual([
        50, 63, 73, 71, 67, 75, 85, 83, 94, 86, 83, 90,
      ]);
      expect(seededData.omtmTrend.map((p) => p.date)).toEqual([
        "2026-11-26",
        "2026-11-27",
        "2026-11-28",
        "2026-11-29",
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
        "2026-12-04",
        "2026-12-05",
        "2026-12-06",
        "2026-12-07",
      ]);
      // By lead source; the demo's spend was entered from 30/11 to 06/12, so 6 of its 7 days count (C-07).
      expect(
        seededData.channels.map((c) => [
          c.channel,
          c.dialogs,
          c.leads,
          c.agreed,
          c.paid,
          c.revenueCents,
          c.spendCents,
        ]),
      ).toEqual([
        ["metaWhatsapp", 4, 4, 3, 2, 163_000, 38_573],
        ["instagramBot", 0, 0, 0, 0, 0, null],
        ["googleAds", 0, 0, 0, 0, 0, 12_858],
        ["googleMaps", 3, 3, 3, 1, 78_400, null],
        ["referrals", 1, 1, 1, 1, 69_000, null],
        ["aiAssistants", 0, 0, 0, 0, 0, null],
        ["partnersB2b", 2, 2, 2, 1, 70_000, null],
      ]);
      // The sprint so far: all 7 days of spend, its 8 orders; the seed keeps no margin snapshots.
      const unit = (await loadMetricsData(tx, now, { margin: true })).unitEconomics;
      expect(unit).toMatchObject({
        paidOrders: 8,
        avgTicketCents: 83_300,
        margin: null,
        blended: { spendCents: 60_000, paid: 8, spendLate: null },
      });
      expect(unit.channels.map((c) => [c.channel, c.spendCents, c.paid])).toEqual([
        ["metaWhatsapp", 45_000, 3],
        ["googleAds", 15_000, 0],
      ]);
      expect(seededData.unitEconomics.margin).toBe("hidden");
      await tx.delete(schema.metricEvents);
      expect((await loadMetricsData(tx, now)).funnel).toEqual({
        dialogs: 0,
        leads: 0,
        quotes: 0,
        agreed: 0,
        paid: 0,
        reviews: 0,
      });
      const at = (days: number) => new Date(now.getTime() - days * 86_400_000);
      const [order] = await tx.select({ id: schema.orders.id }).from(schema.orders).limit(1);
      await tx.insert(schema.metricEvents).values([
        { stage: "dialog_started", ts: at(1), source: "bot" },
        { stage: "dialog_started", ts: at(6.9), source: "bot" },
        { stage: "dialog_started", ts: at(8), source: "bot" },
        { stage: "quote_sent", ts: at(2), source: "app", orderId: order.id },
        { stage: "repeat_order", ts: at(2), source: "app", orderId: order.id },
      ]);
      const data = await loadMetricsData(tx, now);
      expect(data.funnel).toEqual({ dialogs: 2, leads: 0, quotes: 1, agreed: 0, paid: 0, reviews: 0 });
      expect(data.omtm.targetPercent).toBe(25);
    }));

  it("read Reports: the same orders and ledger as Finance", () =>
    seeded(async (tx) => {
      const repos = dbRepositories(tx, systemScope);
      const reports = await repos.reports.load();
      const finance = await repos.finance.load();
      expect(reports.ledger).toEqual(finance.ledger);
      expect(reports.orders).toEqual(finance.orders);
      expect(reports.ledger.length).toBe(demoLedger.length);
      expect(reports.campaigns.length).toBeGreaterThan(0);
    }));

  it("journal the ledger and accountant package exports", () =>
    seeded(async (tx) => {
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: null,
        actorRole: null,
      });
      const ledger = await auditedExport(
        tx,
        context,
        { section: "finance", entityType: "ledger", fileName: "casa-prumo-ledger-test.csv", format: "csv" },
        async (inner) =>
          ledgerFile(
            await dbRepositories(inner, systemScope).finance.load(),
            { city: "all", type: "expense", onlyMissing: false },
            "pt-BR",
          ),
      );
      expect(ledger.rowCount).toBe(demoLedger.filter((e) => e.type === "expense").length);
      const pkg = await auditedExport(
        tx,
        context,
        {
          section: "finance",
          entityType: "accountant_package",
          fileName: "casa-prumo-contador-test.csv",
          format: "csv",
        },
        async (inner) =>
          packageFile(await dbRepositories(inner, systemScope).finance.load(), "2026-11", "2026-12-07")!,
      );
      expect(pkg.content).toContain("Receita;");

      const entries = await tx
        .select()
        .from(schema.auditEvents)
        .where(
          inArray(schema.auditEvents.entityId, [
            "casa-prumo-ledger-test.csv",
            "casa-prumo-contador-test.csv",
          ]),
        );
      expect(entries.map((e) => e.entityType).sort()).toEqual(["accountant_package", "ledger"]);
      expect(entries.every((e) => e.action === "export" && e.section === "finance")).toBe(true);
    }));

  it("journal a report builder export with its row count", () =>
    seeded(async (tx) => {
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: null,
        actorRole: null,
      });
      const fileName = "casa-prumo-pnl-test.csv";
      const file = await auditedExport(
        tx,
        context,
        { section: "reports", entityType: "report", fileName, format: "csv" },
        async (inner) =>
          reportFile(
            await dbRepositories(inner, systemScope).reports.load(),
            "accountant",
            { type: "pnl", period: "week", city: "all" },
            "ru",
          )!,
      );
      expect(file.content).toContain("Выручка;4870,00");
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.entityId, fileName));
      expect(entry).toMatchObject({ action: "export", section: "reports", entityType: "report" });
      expect(entry.summaryRu).toContain(`${file.rowCount} строк`);
    }));

  it("read the price list and the steps in force", () =>
    seeded(async (tx) => {
      const at = new Date("2026-12-07T12:00:00Z");
      const list = await loadPriceList(tx, at, { costs: true });
      const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      expect([...list.services].sort(byId)).toEqual([...demoServices].sort(byId));
      expect(list.services.at(-1)?.combo).toBe(true);
      expect(list.steps).toEqual(demoSteps);
      expect(list.defaultStep).toBe("base");

      // A service taken off the list stays for saved drafts but is not offered; an ended step is gone.
      await tx
        .update(schema.services)
        .set({ active: false })
        .where(eq(schema.services.code, "shelves-mirrors"));
      await tx
        .update(schema.priceSteps)
        .set({ activeTo: new Date("2026-12-01T00:00:00Z") })
        .where(eq(schema.priceSteps.code, "plus60"));
      const later = await loadPriceList(tx, at, { costs: true });
      expect(later.services.find((s) => s.id === "shelves-mirrors")).toMatchObject({ inactive: true });
      expect(later.services.find((s) => s.id === "shelves-mirrors")?.upsell).toBeUndefined();
      expect(later.steps.plus60).toBeUndefined();
      expect(later.steps.plus40).toBe(demoSteps.plus40);
    }));
});
