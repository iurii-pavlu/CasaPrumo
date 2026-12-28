import { describe, expect, it } from "vitest";
import { financeWeek, sprintProfitCents } from "@/demo/company";
import { financePeriods, ledgerEntries } from "@/demo/finance";
import { campaigns, channelWeeks, marketingPeriod } from "@/demo/marketing";
import { paidOrdersInSprint } from "@/demo/selectors";
import { breakdown, pnlTotals } from "@/features/finance/logic";
import { channelRows, totals as marketingTotals } from "@/features/marketing/logic";
import { sumCents } from "@/lib/money";
import { demoReportSources, demoRepositories } from "@/server/repositories/demo";
import {
  addAdFigures,
  buildReport,
  costPerLeadCents,
  csvCount,
  lateSpend,
  parseReportRequest,
  periodsFor,
  ratioText,
  reportCsv,
  reportFileName,
  reportQuery,
  reportTypes,
  resolveSpec,
  type CampaignFigures,
  type ChannelFigures,
  type Report,
  type ReportSources,
  type ReportSpec,
  type TextRef,
} from "./builder-logic";
import { isDay, isReportRange, isWholeMonths, lastMonthOf, longRange, rangeLabel } from "./period";

const calendar = await demoRepositories.reports.calendar();
const everything = { orderSource: true, installerOrders: true };
const accountantDetail = { orderSource: false, installerOrders: false };
const periods = ["week", "month", "sprint"] as const;

type Asked = Pick<ReportSpec, "type" | "city"> & { period: (typeof periods)[number] };
const report = ({ type, period, city }: Asked, src: ReportSources = demoReportSources, detail = everything) =>
  buildReport({ type, period, city, range: financePeriods[period] }, src, detail);

const cellOf = (r: Report, rowId: string, column: string) =>
  r.rows.find((x) => x.id === rowId)?.cells[column];
const amountOf = (r: Report, rowId: string) => cellOf(r, rowId, "amount");
const noteIds = (r: Report) => r.notes.map((n) => n.id);

const labels = {
  column: (id: string) => id,
  text: (ref: TextRef) => {
    if (ref.ns === "raw") return ref.value;
    if (ref.ns === "localized") return ref.value.ru;
    return ref.ns === "payNoCity" ? `${ref.person.ru} (no city)` : ref.key;
  },
  date: (iso: string) => iso,
};

describe("periods of a report", () => {
  it("offers the Finance periods, the month before and own days; ad figures of the demo have one week", () => {
    expect(calendar.periods).toMatchObject(financePeriods);
    expect(calendar.periods.lastMonth).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodsFor("pnl", calendar)).toEqual(["week", "month", "lastMonth", "sprint", "custom"]);
    for (const type of ["ads", "contractors"] as const) {
      expect(periodsFor(type, calendar)).toEqual(["week"]);
      expect(resolveSpec({ type, period: "sprint" }, "all", calendar)).toMatchObject({
        period: "week",
        range: marketingPeriod,
      });
      expect(periodsFor(type, { ...calendar, adWeekOnly: false })).toHaveLength(5);
    }
  });

  it("knows a real day and a period a report may cover", () => {
    expect(isDay("2028-02-29")).toBe(true);
    for (const no of ["2027-02-29", "2026-13-01", "26-12-07", "", "2026-12-07T00:00"])
      expect(isDay(no)).toBe(false);
    const ok = (from: string, to: string) => isReportRange({ from, to }, "2026-12-07");
    expect(ok("2026-11-01", "2026-12-07")).toBe(true);
    expect(ok("2026-12-07", "2026-12-07")).toBe(true);
    expect(ok("2026-12-07", "2026-12-06")).toBe(false);
    expect(ok("2026-12-01", "2026-12-08")).toBe(false);
    expect(ok("2019-12-31", "2026-12-07")).toBe(false);
  });

  it("the month before, also over New Year, and whole months", () => {
    expect(lastMonthOf("2027-01-05")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(lastMonthOf("2027-03-31")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    const whole = (from: string, to: string) => isWholeMonths({ from, to }, "2027-01-05");
    expect(whole("2026-11-01", "2026-11-30")).toBe(true);
    expect(whole("2026-11-01", "2026-12-31")).toBe(true);
    expect(whole("2027-01-01", "2027-01-05")).toBe(true);
    expect(whole("2026-11-01", "2026-11-29")).toBe(false);
    expect(whole("2026-11-02", "2026-11-30")).toBe(false);
  });

  it("writes the years once the days are not all of this year", () => {
    expect(rangeLabel(financePeriods.week, "2026-12-07")).toBe("30/11–06/12");
    expect(rangeLabel(financePeriods.week, "2027-01-02")).toBe("30/11/2026–06/12/2026");
    expect(longRange({ from: "2026-12-07", to: "2026-12-07" })).toBe("07/12/2026");
  });

  it("reads an address and refuses unknown values", () => {
    const parse = (query: string) => parseReportRequest(new URLSearchParams(query));
    expect(parse("")).toEqual({ type: "pnl", period: "week" });
    expect(parse("type=salaries")).toBeNull();
    expect(parse("period=decade")).toBeNull();
    const own = parse("type=orders&period=custom&from=2026-11-26&to=2026-12-01")!;
    const spec = resolveSpec(own, "blumenau", calendar)!;
    expect(spec).toEqual({
      type: "orders",
      period: "custom",
      city: "blumenau",
      range: { from: "2026-11-26", to: "2026-12-01" },
    });
    // The address of a report leads back to the same report.
    expect(resolveSpec(parse(String(reportQuery(spec)))!, "blumenau", calendar)).toEqual(spec);
    expect(resolveSpec(parse("period=custom")!, "all", calendar)).toBeNull();
    expect(resolveSpec(parse("period=custom&from=2026-12-01&to=2026-12-31")!, "all", calendar)).toBeNull();
    // Days beside a named period are not read: the period has its own.
    expect(resolveSpec(parse("period=week&from=2020-01-01&to=2020-01-02")!, "all", calendar)!.range).toEqual(
      financePeriods.week,
    );
  });
});

describe("P&L report ties to Finance and Goals", () => {
  it("week 30/11–06/12: R$ 4.870 − R$ 1.750 = R$ 3.120, as on Goals", () => {
    const r = report({ type: "pnl", period: "week", city: "all" });
    expect(amountOf(r, "revenue")).toBe(financeWeek.revenueCents);
    expect(amountOf(r, "costs")).toBe(financeWeek.costsCents);
    expect(r.totals.amount).toBe(financeWeek.revenueCents - financeWeek.costsCents);
  });

  it("sprint profit is the Goals launch-condition figure", () => {
    expect(report({ type: "pnl", period: "sprint", city: "all" }).totals.amount).toBe(sprintProfitCents);
  });

  it("category lines add up to their group for every period", () => {
    for (const period of periods) {
      const r = report({ type: "pnl", period, city: "all" });
      const lines = (prefix: string) =>
        sumCents(r.rows.filter((row) => row.id.startsWith(prefix)).map((row) => row.cells.amount as number));
      expect(lines("income-"), period).toBe(amountOf(r, "revenue"));
      expect(lines("expense-"), period).toBe(amountOf(r, "costs"));
      expect(amountOf(r, "revenue"), period).toBe(
        pnlTotals(ledgerEntries, financePeriods[period]).incomeCents,
      );
    }
  });

  it("a city counts only its own entries and says so", () => {
    const [blu, bc, all] = (["blumenau", "balneario-camboriu", "all"] as const).map((city) =>
      report({ type: "pnl", period: "sprint", city }),
    ) as [Report, Report, Report];
    const noCity = sumCents(
      ledgerEntries
        .filter((e) => e.type === "income" && !e.cityId && e.date >= financePeriods.sprint.from)
        .map((e) => e.amountCents),
    );
    expect((amountOf(blu, "revenue") as number) + (amountOf(bc, "revenue") as number) + noCity).toBe(
      amountOf(all, "revenue"),
    );
    expect(noteIds(blu)).toContain("cityOnlyAllocated");
    expect(noteIds(all)).not.toContain("cityOnlyAllocated");
  });

  it("one city names what it leaves out under the total, in the P&L and by channel; all cities leave nothing out", () => {
    const entry = ledgerEntries.find((e) => e.type === "expense")!;
    const own = (id: string, patch: Partial<typeof entry>) => ({
      ...entry,
      id,
      cityId: undefined,
      date: financePeriods.week.from,
      ...patch,
    });
    const src: ReportSources = {
      ...demoReportSources,
      ledger: [
        own("sale", { type: "income", category: "services", amountCents: 100_000, cityId: "blumenau" }),
        own("sale-bc", {
          type: "income",
          category: "services",
          amountCents: 50_000,
          cityId: "balneario-camboriu",
        }),
        own("rent", { category: "software", amountCents: 7_000 }),
        own("pay", { category: "payouts", amountCents: 25_000 }),
        own("other", { type: "income", category: "services", amountCents: 1_000 }),
        own("drill", { type: "investment", amountCents: 90_000 }),
        own("before", { amountCents: 3_000, date: "2020-01-01" }),
      ],
    };
    const outside = (r: Report) => Object.fromEntries((r.outside ?? []).map((x) => [x.id, x.cells]));
    const build = (type: "pnl" | "channels", city: ReportSpec["city"]) =>
      report({ type, period: "week", city }, src);

    const blu = build("pnl", "blumenau");
    expect(blu.totals.amount).toBe(100_000);
    expect(outside(blu)).toMatchObject({
      incomeNoCity: { amount: 1_000 },
      costsNoCity: { amount: 7_000 },
      payoutsNoCity: { amount: 25_000 },
    });
    // 1.000,00 + 500,00 + 10,00 − 70,00 − 250,00.
    expect(build("pnl", "all").totals.amount).toBe(100_000 + 50_000 + 1_000 - 7_000 - 25_000);
    expect(outside(build("channels", "blumenau"))).toMatchObject({
      incomeNoCity: { income: 1_000, expense: 0, result: 1_000 },
      costsNoCity: { income: 0, expense: 7_000, result: -7_000 },
      payoutsNoCity: { income: 0, expense: 25_000, result: -25_000 },
    });
    for (const type of ["pnl", "channels"] as const) expect(build(type, "all").outside).toEqual([]);

    // The file has them after the total.
    expect(reportCsv(blu, labels).trimEnd().split("\r\n").slice(-4)).toEqual([
      "profit;1000,00",
      "incomeNoCity;10,00",
      "costsNoCity;70,00",
      "payoutsNoCity;250,00",
    ]);
  });

  it("money given back is a minus line of the income, as in Finance", () => {
    const refund = { ...ledgerEntries.find((e) => e.type === "income" && e.date === "2026-12-01")! };
    const src = {
      ...demoReportSources,
      ledger: [...ledgerEntries, { ...refund, id: "refund", amountCents: -10_000 }],
    };
    const before = report({ type: "pnl", period: "week", city: "all" });
    const after = report({ type: "pnl", period: "week", city: "all" }, src);
    expect(after.totals.amount).toBe((before.totals.amount as number) - 10_000);
  });
});

describe("orders report", () => {
  it("lists the paid sprint orders of Orders and Goals, oldest first", () => {
    const r = report({ type: "orders", period: "sprint", city: "all" });
    const paid = paidOrdersInSprint();
    expect(r.rows).toHaveLength(paid.length);
    expect(r.totals.amount).toBe(sumCents(paid.map((o) => o.amountCents ?? 0)));
    const dates = r.rows.map((row) => row.cells.paidAt as string);
    expect(dates).toEqual([...dates].sort());
  });

  it("splits by city without losing orders", () => {
    const count = (city: ReportSpec["city"]) =>
      report({ type: "orders", period: "sprint", city }).rows.length;
    expect(count("blumenau") + count("balneario-camboriu")).toBe(count("all"));
  });

  it("names the source only to a reader who sees Orders or Marketing", () => {
    const spec = { type: "orders", period: "sprint", city: "all" } as const;
    expect(report(spec).columns.map((c) => c.id)).toContain("source");
    const r = report(spec, demoReportSources, accountantDetail);
    expect(r.columns.map((c) => c.id)).toEqual(["paidAt", "number", "client", "city", "job", "amount"]);
    for (const row of r.rows) expect(row.cells).not.toHaveProperty("source");
  });
});

describe("the money of the channels uses the Finance breakdown", () => {
  it("rows add up to the P&L totals", () => {
    for (const period of periods) {
      const r = report({ type: "channels", period, city: "all" });
      const t = pnlTotals(ledgerEntries, financePeriods[period]);
      expect(sumCents(r.rows.map((row) => row.cells.income as number)), period).toBe(t.incomeCents);
      expect(sumCents(r.rows.map((row) => row.cells.expense as number)), period).toBe(t.expenseCents);
      expect(r.totals.result, period).toBe(t.profitCents);
    }
  });
});

const figures = {
  spendCents: null,
  spendThrough: null,
  leads: 0,
  quotes: 0,
  orders: 0,
  revenueCents: 0,
} as const;

describe("ads report: what the channels cost and brought", () => {
  it("gives the Marketing table of the demo week, for all cities and for one", () => {
    for (const city of ["all", "blumenau"] as const) {
      const r = report({ type: "ads", period: "week", city });
      const rows = channelRows(channelWeeks, city);
      const t = marketingTotals(rows);
      expect(r.totals, city).toMatchObject({
        spend: t.spendCents,
        leads: t.leads,
        quotes: t.quotes,
        orders: t.orders,
        revenue: t.revenueCents,
        cac: t.cacCents,
        roas: t.roas,
      });
      const meta = rows.find((c) => c.channel === "meta")!;
      expect(cellOf(r, "metaWhatsapp", "spend"), city).toBe(meta.spendCents);
    }
  });

  const channels: ChannelFigures[] = [
    {
      ...figures,
      channel: "metaWhatsapp",
      cityId: "blumenau",
      spendCents: 15_000,
      spendThrough: "2026-12-05",
      leads: 4,
      orders: 3,
      revenueCents: 100_000,
    },
    {
      ...figures,
      channel: "googleAds",
      cityId: null,
      spendCents: 3_000,
      spendThrough: "2026-12-06",
      leads: 1,
    },
    { ...figures, channel: "googleAds", cityId: "blumenau", orders: 1, revenueCents: 50_000 },
    {
      ...figures,
      channel: "referrals",
      cityId: "balneario-camboriu",
      leads: 1,
      orders: 1,
      revenueCents: 60_000,
    },
    { ...figures, channel: "googleMaps", cityId: "blumenau", spendThrough: "2026-10-01" },
  ];
  const src: ReportSources = { ...demoReportSources, channels, adWeekOnly: false };

  it("CAC and ROAS from the spend and the paid orders; a channel without spend has none", () => {
    const r = report({ type: "ads", period: "week", city: "all" }, src);
    // Nothing in the period: Google Maps is left out.
    expect(r.rows.map((x) => x.id)).toEqual(["metaWhatsapp", "googleAds", "referrals"]);
    expect(cellOf(r, "metaWhatsapp", "cac")).toBe(5_000);
    expect(cellOf(r, "metaWhatsapp", "roas")).toBe(6.7);
    expect(cellOf(r, "googleAds", "cac")).toBe(3_000);
    expect(cellOf(r, "referrals", "spend")).toBeNull();
    expect(cellOf(r, "referrals", "cac")).toBeNull();
    // 180,00 over 5 paid orders; 2.100 ÷ 180 = 11,67.
    expect(r.totals).toMatchObject({ spend: 18_000, orders: 5, cac: 3_600, roas: 11.7 });
    expect(r.notes).toContainEqual({ id: "spendLate", date: "2026-12-05" });
    expect(noteIds(r)).toContain("fewData");
    expect(noteIds(r)).not.toContain("sharedSpend");
  });

  it("the spend of every city's campaigns belongs to no city: that city's CAC is not known", () => {
    const r = report({ type: "ads", period: "week", city: "blumenau" }, src);
    expect(cellOf(r, "metaWhatsapp", "cac")).toBe(5_000);
    expect(cellOf(r, "googleAds", "spend")).toBeNull();
    expect(cellOf(r, "googleAds", "cac")).toBeNull();
    expect(r.totals.cac).toBeNull();
    expect(r.totals.roas).toBeNull();
    expect(r.totals.spend).toBe(15_000);
    expect(noteIds(r)).toContain("sharedSpend");
  });

  it("spend is late only for days that are over", () => {
    const on = (spendThrough: string) => [{ ...figures, spendThrough }];
    const week = financePeriods.week;
    expect(lateSpend(on("2026-12-06"), week, "2026-12-07")).toBeNull();
    expect(lateSpend(on("2026-12-05"), week, "2026-12-07")).toBe("2026-12-05");
    expect(lateSpend(on("2026-12-06"), { from: "2026-12-01", to: "2026-12-07" }, "2026-12-07")).toBeNull();
    expect(lateSpend([figures], week, "2026-12-07")).toBeNull();
  });

  it("spend entered as zero is R$ 0, none entered is not known", () => {
    expect(addAdFigures([figures, figures]).spendCents).toBeNull();
    expect(addAdFigures([figures, { ...figures, spendCents: 0 }]).spendCents).toBe(0);
  });
});

describe("contractors report", () => {
  it("sums the Marketing campaigns, which match the paid channels' spend", () => {
    const r = report({ type: "contractors", period: "week", city: "all" });
    const spend = sumCents(campaigns.map((c) => c.spendCents));
    expect(r.totals.spend).toBe(spend);
    expect(spend).toBe(sumCents(channelWeeks.map((c) => c.spendCents ?? 0)));
    expect(noteIds(r)).toEqual(expect.arrayContaining(["contractorsOnly", "adWeekOnly"]));
  });

  it("a campaign of every city stands in each city; a closed one without figures in none", () => {
    const campaign: CampaignFigures = {
      ...figures,
      code: "IG09",
      name: "Teste",
      channel: "meta",
      cityId: null,
      status: "active",
      contractor: { ru: "Подрядчик", "pt-BR": "Prestador" },
    };
    const src: ReportSources = {
      ...demoReportSources,
      campaigns: [
        campaign,
        {
          ...campaign,
          code: "IG10",
          cityId: "blumenau",
          status: "closed",
          spendCents: 10_000,
          leads: 3,
          orders: 1,
        },
        { ...campaign, code: "IG11", status: "closed" },
      ],
    };
    const ids = (city: ReportSpec["city"]) =>
      report({ type: "contractors", period: "week", city }, src).rows.map((r) => r.id);
    expect(ids("all")).toEqual(["IG09", "IG10"]);
    expect(ids("blumenau")).toEqual(["IG09", "IG10"]);
    expect(ids("balneario-camboriu")).toEqual(["IG09"]);
    const r = report({ type: "contractors", period: "week", city: "all" }, src);
    expect(cellOf(r, "IG10", "costPerLead")).toBe(3_333);
    expect(cellOf(r, "IG10", "cac")).toBe(10_000);
    expect(cellOf(r, "IG09", "spend")).toBeNull();
  });

  it("cost per lead is whole centavos and empty without leads or spend", () => {
    expect(costPerLeadCents(12_000, 3)).toBe(4_000);
    expect(costPerLeadCents(10_000, 3)).toBe(3_333);
    expect(costPerLeadCents(6_000, 0)).toBeNull();
    expect(costPerLeadCents(null, 3)).toBeNull();
  });
});

describe("installers report", () => {
  const spec = { type: "installers", period: "month", city: "all" } as const;
  const [first] = demoReportSources.orders.filter((o) => o.status === "paid" && o.paidAt! >= "2026-12-01");
  const src: ReportSources = {
    ...demoReportSources,
    people: [
      { id: "a", role: "installer", displayName: { ru: "Аня", "pt-BR": "Ana" } },
      { id: "b", role: "installer", displayName: { ru: "Боря", "pt-BR": "Beto" } },
      { id: "c", role: "manager", displayName: { ru: "Вера", "pt-BR": "Vera" } },
    ],
    // One order done by two people.
    team: ["a", "b"].map((personId) => ({ orderNumber: first!.number, personId })),
    payouts: [
      {
        id: "p1",
        personId: "a",
        period: { from: "2026-12-01", to: "2026-12-31" },
        jobs: 1,
        accruedCents: 12_345,
        dueDate: "2027-01-05",
        status: "due",
      },
      {
        id: "p0",
        personId: "a",
        period: { from: "2026-11-01", to: "2026-11-30" },
        jobs: 1,
        accruedCents: 99_999,
        dueDate: "2026-12-05",
        status: "paid",
      },
    ],
    ledger: [
      {
        id: "out",
        date: "2026-12-05",
        type: "expense",
        category: "payouts",
        amountCents: 99_999,
        method: "pix",
        description: { ru: "", "pt-BR": "" },
        receipt: false,
        personId: "a",
      },
      {
        id: "fuel",
        date: "2026-12-05",
        type: "expense",
        category: "fuel",
        amountCents: 5_000,
        method: "pix",
        description: { ru: "", "pt-BR": "" },
        receipt: false,
        personId: "a",
      },
    ],
  };

  it("an order of two installers stands in both rows and once in the total", () => {
    const r = report(spec, src);
    expect(r.rows.map((x) => x.id)).toEqual(["a", "b"]);
    for (const id of ["a", "b"]) {
      expect(cellOf(r, id, "orders")).toBe(1);
      expect(cellOf(r, id, "revenue")).toBe(first!.amountCents);
    }
    expect(r.totals).toMatchObject({ orders: 1, revenue: first!.amountCents });
    expect(noteIds(r)).toContain("sharedOrders");
  });

  it("accrued is the payout of the month, paid out is the payout expense of these days", () => {
    const r = report(spec, src);
    expect(cellOf(r, "a", "accrued")).toBe(12_345);
    expect(cellOf(r, "a", "paidOut")).toBe(99_999);
    expect(r.totals).toMatchObject({ accrued: 12_345, paidOut: 99_999 });
    // The P&L by person of Finance counts the same money, with the person's other expenses.
    const person = breakdown(src.ledger, "person", financePeriods.month).find((b) => b.key === "a")!;
    expect(person.expenseCents).toBe(99_999 + 5_000);
  });

  it("accrued shows for whole months and all cities only, and the note says so", () => {
    for (const asked of [
      { ...spec, period: "week" },
      { ...spec, city: "blumenau" },
    ] as const) {
      const r = report(asked, src);
      expect(r.columns.map((c) => c.id)).toEqual(["person", "orders", "revenue", "paidOut"]);
      expect(noteIds(r)).toContain("accruedMonths");
    }
    expect(noteIds(report(spec, src))).not.toContain("accruedMonths");
  });

  describe("a payout for work in two cities", () => {
    const pay = (
      id: string,
      personId: string,
      amountCents: number,
      cityId?: "blumenau" | "balneario-camboriu",
    ) => ({
      ...src.ledger[0]!,
      id,
      personId,
      amountCents,
      ...(cityId && { cityId }),
    });
    const two: ReportSources = {
      ...src,
      team: [{ orderNumber: first!.number, personId: "a" }],
      ledger: [
        pay("both", "a", 25_000),
        pay("blu", "b", 10_000, "blumenau"),
        pay("bc", "b", 7_000, "balneario-camboriu"),
        pay("b-both", "b", 1_000),
      ],
    };
    const inCity = (city: ReportSpec["city"]) => report({ ...spec, city }, two);

    it("stands whole on a line of its own in each city, outside the total", () => {
      const r = inCity(first!.cityId);
      // The person with orders here but no pay for this city alone: unknown, not R$ 0,00.
      expect(cellOf(r, "a", "orders")).toBe(1);
      expect(cellOf(r, "a", "paidOut")).toBeNull();
      expect(cellOf(r, "a-no-city", "paidOut")).toBe(25_000);
      expect(cellOf(r, "b-no-city", "paidOut")).toBe(1_000);
      expect(noteIds(r)).toContain("payNoCity");
      expect(inCity("blumenau").totals.paidOut).toBe(10_000);
      expect(cellOf(inCity("blumenau"), "b", "paidOut")).toBe(10_000);
      expect(inCity("balneario-camboriu").totals.paidOut).toBe(7_000);
    });

    it("the cities and these lines add up to the report of all cities, and the P&L by city agrees", () => {
      const all = inCity("all");
      expect(all.rows.map((x) => x.id).sort()).toEqual(["a", "b"]);
      expect(all.totals.paidOut).toBe(43_000);
      expect(noteIds(all)).not.toContain("payNoCity");
      const cities = (["blumenau", "balneario-camboriu"] as const).map(inCity);
      const own = cities.map((r) => r.totals.paidOut as number);
      const lines = cities[0]!.rows
        .filter((x) => x.id.endsWith("-no-city"))
        .map((x) => x.cells.paidOut as number);
      expect(sumCents([...own, ...lines])).toBe(43_000);

      const costs = (city: ReportSpec["city"]) =>
        cellOf(report({ ...spec, type: "pnl", city }, two), "expense-payouts", "amount");
      expect(costs("all")).toBe(43_000);
      expect([costs("blumenau"), costs("balneario-camboriu")]).toEqual(own);
    });

    it("the accountant and the CSV get the same line", () => {
      const r = report({ ...spec, city: "blumenau" }, two, accountantDetail);
      expect(r.rows.map((x) => x.id)).toEqual(["b", "a-no-city", "b-no-city"]);
      expect(reportCsv(r, labels)).toContain("Аня (no city);250,00");
    });
  });

  it("a paid order without an installer is not in the total, and a note says so", () => {
    expect(noteIds(report(spec, src))).toContain("noInstaller");
    const everyone = src.orders.map((o) => ({ orderNumber: o.number, personId: "a" }));
    expect(noteIds(report(spec, { ...src, team: everyone }))).not.toContain("noInstaller");
  });

  it("without Team: the pay alone, no orders or revenue of a person", () => {
    const r = report(spec, src, accountantDetail);
    expect(r.columns.map((c) => c.id)).toEqual(["person", "accrued", "paidOut"]);
    expect(r.rows.map((x) => x.id)).toEqual(["a"]);
    expect(Object.keys(r.rows[0]!.cells).sort()).toEqual(["accrued", "paidOut", "person"]);
    expect(Object.keys(r.totals).sort()).toEqual(["accrued", "paidOut", "person"]);
  });

  it("the demo: the installer of the ledger with their paid orders", () => {
    const r = report({ ...spec, period: "sprint" });
    expect(r.rows.map((row) => row.id)).toEqual(["installer-1"]);
    expect(r.rows[0]!.cells.orders).toBeGreaterThan(0);
    expect(r.totals.orders).toBe(r.rows[0]!.cells.orders);
  });
});

describe("report CSV", () => {
  it("writes counts as whole numbers only and a ratio with one decimal", () => {
    expect(csvCount(7)).toBe("7");
    expect(() => csvCount(1.5)).toThrow();
    expect(() => csvCount(-1)).toThrow();
    expect(ratioText(6.7)).toBe("6,7");
    expect(ratioText(14)).toBe("14,0");
  });

  it("has a header, one line per row and the totals line", () => {
    for (const type of reportTypes) {
      const r = report({ type, period: "week", city: "all" });
      const lines = reportCsv(r, labels).replace(/^﻿/, "").trimEnd().split("\r\n");
      expect(lines, type).toHaveLength(r.rows.length + 2);
      expect(lines[0]!.split(";"), type).toHaveLength(r.columns.length);
    }
  });

  it("writes money as plain numbers, leaves an unknown amount empty and escapes text", () => {
    const r = report({ type: "pnl", period: "week", city: "all" });
    const csv = reportCsv(r, labels);
    expect(csv).toContain("revenue;4870,00\r\n");
    expect(csv).toContain("profit;3120,00\r\n");
    const evil: Report = {
      ...r,
      rows: [
        { id: "x", cells: { line: { ns: "raw", value: "=HYPERLINK(1)" }, amount: -500 } },
        { id: "y", cells: { line: { ns: "raw", value: "none" }, amount: null } },
      ],
    };
    expect(reportCsv(evil, labels)).toContain("'=HYPERLINK(1);-5,00\r\nnone;\r\n");
  });

  it("names the file after type, dates and city", () => {
    const { spec } = report({ type: "orders", period: "week", city: "blumenau" });
    expect(reportFileName(spec)).toBe("casa-prumo-orders-2026-11-30-2026-12-06-blumenau.csv");
    expect(reportFileName(spec, "pdf")).toBe("casa-prumo-orders-2026-11-30-2026-12-06-blumenau.pdf");
  });
});
