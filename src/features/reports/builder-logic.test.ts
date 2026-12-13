import { describe, expect, it } from "vitest";
import { financeWeek, sprintProfitCents } from "@/demo/company";
import { financePeriods, ledgerEntries } from "@/demo/finance";
import { campaigns, channelWeeks, marketingPeriod } from "@/demo/marketing";
import { paidOrdersInSprint } from "@/demo/selectors";
import { pnlTotals } from "@/features/finance/logic";
import { sumCents } from "@/lib/money";
import {
  buildReport,
  costPerLeadCents,
  csvCount,
  parseReportSpec,
  periodsFor,
  reportCsv,
  reportFileName,
  reportPeriods,
  reportTypes,
  type Report,
  type TextRef,
} from "./builder-logic";

const amountOf = (report: Report, rowId: string) => report.rows.find((r) => r.id === rowId)?.cells.amount;

const labels = {
  column: (id: string) => id,
  text: (ref: TextRef) => (ref.ns === "raw" ? ref.value : ref.ns === "localized" ? ref.value.ru : ref.key),
  date: (iso: string) => iso,
};

describe("P&L report ties to Finance and Goals", () => {
  it("week 30/11–06/12: R$ 4.870 − R$ 1.750 = R$ 3.120, as on Goals", () => {
    const r = buildReport({ type: "pnl", period: "week", city: "all" });
    expect(amountOf(r, "revenue")).toBe(financeWeek.revenueCents);
    expect(amountOf(r, "costs")).toBe(financeWeek.costsCents);
    expect(r.totals.amount).toBe(financeWeek.revenueCents - financeWeek.costsCents);
  });

  it("sprint profit is the Goals launch-condition figure", () => {
    expect(buildReport({ type: "pnl", period: "sprint", city: "all" }).totals.amount).toBe(sprintProfitCents);
  });

  it("category lines add up to their group for every period", () => {
    for (const period of reportPeriods) {
      const r = buildReport({ type: "pnl", period, city: "all" });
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
    const blu = buildReport({ type: "pnl", period: "sprint", city: "blumenau" });
    const bc = buildReport({ type: "pnl", period: "sprint", city: "balneario-camboriu" });
    const all = buildReport({ type: "pnl", period: "sprint", city: "all" });
    const noCity = sumCents(
      ledgerEntries
        .filter((e) => e.type === "income" && !e.cityId && e.date >= financePeriods.sprint.from)
        .map((e) => e.amountCents),
    );
    expect((amountOf(blu, "revenue") as number) + (amountOf(bc, "revenue") as number) + noCity).toBe(
      amountOf(all, "revenue"),
    );
    expect(blu.notes).toContain("cityOnlyAllocated");
    expect(all.notes).not.toContain("cityOnlyAllocated");
  });
});

describe("orders report", () => {
  it("lists the paid sprint orders of Orders and Goals, oldest first", () => {
    const r = buildReport({ type: "orders", period: "sprint", city: "all" });
    const paid = paidOrdersInSprint();
    expect(r.rows).toHaveLength(paid.length);
    expect(r.totals.amount).toBe(sumCents(paid.map((o) => o.amountCents ?? 0)));
    expect(r.totals.paidAt).toEqual({ ns: "line", key: "totalOrders", count: paid.length });
    const dates = r.rows.map((row) => row.cells.paidAt as string);
    expect(dates).toEqual([...dates].sort());
  });

  it("splits by city without losing orders", () => {
    const count = (city: "all" | "blumenau" | "balneario-camboriu") =>
      buildReport({ type: "orders", period: "sprint", city }).rows.length;
    expect(count("blumenau") + count("balneario-camboriu")).toBe(count("all"));
  });
});

describe("channels and installers use the Finance breakdown", () => {
  it("channel rows add up to the P&L totals", () => {
    for (const period of reportPeriods) {
      const r = buildReport({ type: "channels", period, city: "all" });
      const t = pnlTotals(ledgerEntries, financePeriods[period]);
      expect(sumCents(r.rows.map((row) => row.cells.income as number)), period).toBe(t.incomeCents);
      expect(sumCents(r.rows.map((row) => row.cells.expense as number)), period).toBe(t.expenseCents);
      expect(r.totals.result, period).toBe(t.profitCents);
    }
  });

  it("installers show only installers, with paid jobs counted from the ledger", () => {
    const r = buildReport({ type: "installers", period: "sprint", city: "all" });
    expect(r.rows.map((row) => row.id)).toEqual(["installer-1"]);
    const jobs = ledgerEntries.filter(
      (e) => e.type === "income" && e.personId === "installer-1" && e.orderNumber && e.date >= "2026-11-26",
    ).length;
    expect(r.rows[0].cells.jobs).toBe(jobs);
    expect(r.totals.jobs).toBe(jobs);
    expect(r.notes).toContain("noPayouts");
  });
});

describe("contractors report", () => {
  it("sums the Marketing campaigns, which match the paid channels' spend", () => {
    const r = buildReport({ type: "contractors", period: "week", city: "all" });
    const spend = sumCents(campaigns.map((c) => c.spendCents));
    expect(r.totals.spend).toBe(spend);
    expect(spend).toBe(sumCents(channelWeeks.map((c) => c.spendCents ?? 0)));
    expect(r.range).toEqual(marketingPeriod);
    expect(r.notes).toEqual(["campaignsWeekOnly"]);
  });

  it("offers only the campaign week: a weekly figure never carries a month or sprint label", () => {
    expect(periodsFor("contractors")).toEqual(["week"]);
    expect(financePeriods.week).toEqual(marketingPeriod);
    for (const period of reportPeriods) {
      const r = buildReport({ type: "contractors", period, city: "all" });
      expect(r.spec.period, period).toBe("week");
      expect(r.range, period).toEqual(financePeriods[r.spec.period]);
    }
    expect(parseReportSpec("contractors", "sprint", "all").period).toBe("week");
  });

  it("cost per lead is whole centavos and empty without leads", () => {
    expect(costPerLeadCents(12_000, 3)).toBe(4_000);
    expect(costPerLeadCents(10_000, 3)).toBe(3_333);
    expect(costPerLeadCents(6_000, 0)).toBeNull();
  });
});

describe("every report covers the period it is labelled with", () => {
  it("range is the dated period of the spec, for every type, period and city", () => {
    for (const type of reportTypes)
      for (const period of periodsFor(type))
        for (const city of ["all", "blumenau", "balneario-camboriu"] as const) {
          const r = buildReport({ type, period, city });
          expect(r.spec, `${type} ${period} ${city}`).toEqual({ type, period, city });
          expect(r.range, `${type} ${period}`).toEqual(financePeriods[period]);
        }
  });

  it("other types offer every period", () => {
    for (const type of reportTypes.filter((t) => t !== "contractors"))
      expect(periodsFor(type), type).toEqual(reportPeriods);
  });
});

describe("report CSV", () => {
  it("writes counts as whole numbers only", () => {
    expect(csvCount(7)).toBe("7");
    expect(() => csvCount(1.5)).toThrow();
    expect(() => csvCount(-1)).toThrow();
  });

  it("has a header, one line per row and the totals line", () => {
    for (const type of reportTypes) {
      const r = buildReport({ type, period: "sprint", city: "all" });
      const lines = reportCsv(r, labels).replace(/^﻿/, "").trimEnd().split("\r\n");
      expect(lines, type).toHaveLength(r.rows.length + 2);
      expect(lines[0].split(";"), type).toHaveLength(r.columns.length);
    }
  });

  it("writes money as plain numbers and escapes text", () => {
    const r = buildReport({ type: "pnl", period: "week", city: "all" });
    const csv = reportCsv(r, labels);
    expect(csv).toContain("revenue;4870,00\r\n");
    expect(csv).toContain("profit;3120,00\r\n");
    const evil: Report = {
      ...r,
      rows: [{ id: "x", cells: { line: { ns: "raw", value: "=HYPERLINK(1)" }, amount: -500 } }],
    };
    expect(reportCsv(evil, labels)).toContain("'=HYPERLINK(1);-5,00");
  });

  it("names the file after type, dates and city", () => {
    const r = buildReport({ type: "orders", period: "week", city: "blumenau" });
    expect(reportFileName(r)).toBe("casa-prumo-orders-2026-11-30-2026-12-06-blumenau.csv");
  });
});

describe("print page query", () => {
  it("accepts known values and falls back on anything else", () => {
    expect(parseReportSpec("orders", "month", "blumenau")).toEqual({
      type: "orders",
      period: "month",
      city: "blumenau",
    });
    expect(parseReportSpec("payroll", "year", "itajai")).toEqual({
      type: "pnl",
      period: "week",
      city: "all",
    });
    expect(parseReportSpec(undefined, undefined, undefined)).toEqual({
      type: "pnl",
      period: "week",
      city: "all",
    });
  });
});
