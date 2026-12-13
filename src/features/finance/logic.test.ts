import { describe, expect, it } from "vitest";
import { company, financeWeek, people, sprintProfitCents } from "@/demo/company";
import {
  dasMeiMonthlyCents,
  financePeriods,
  ledgerCategories,
  ledgerEntries,
  openingCashCents,
  type LedgerEntry,
} from "@/demo/finance";
import { channelWeeks } from "@/demo/marketing";
import { orders } from "@/demo/orders";
import {
  breakdown,
  breakdownDimensions,
  byCategory,
  cashBalance,
  cashChangeOn,
  filterLedger,
  missingReceipts,
  parseAmountInput,
  pnlTotals,
  shortRange,
  UNALLOCATED,
} from "./logic";

describe("finance seed agrees with Goals and the top bar (A-23)", () => {
  it("week 30/11–06/12: revenue R$ 4.870, costs R$ 1.750, profit R$ 3.120", () => {
    const week = pnlTotals(ledgerEntries, financePeriods.week);
    expect(financePeriods.week).toEqual({ from: financeWeek.from, to: financeWeek.to });
    expect(week.incomeCents).toBe(financeWeek.revenueCents);
    expect(week.expenseCents).toBe(financeWeek.costsCents);
    expect(week.profitCents).toBe(312_000);
  });

  it("sprint profit since 26/11 is R$ 5.640", () => {
    expect(financePeriods.sprint.from).toBe(company.sprint.startDate);
    expect(financePeriods.sprint.to).toBe(company.today);
    expect(pnlTotals(ledgerEntries, financePeriods.sprint).profitCents).toBe(sprintProfitCents);
  });

  it("cash is R$ 8.430 now and changed +R$ 980 today", () => {
    expect(cashBalance(openingCashCents, ledgerEntries, company.today)).toBe(company.cashCents);
    expect(cashChangeOn(ledgerEntries, company.today)).toBe(company.cashChangeTodayCents);
  });

  it("week ad spend equals the paid channels on Marketing", () => {
    const marketingSpend = channelWeeks.reduce((s, c) => s + (c.spendCents ?? 0), 0);
    const ads = byCategory(ledgerEntries, "expense", financePeriods.week).find((l) => l.category === "ads");
    expect(ads?.amountCents).toBe(marketingSpend);
  });

  it("order payments match the paid orders' amount and city", () => {
    for (const o of orders.filter((x) => x.status === "paid")) {
      const entry = ledgerEntries.find((e) => e.orderNumber === o.number);
      expect(entry, o.number).toBeDefined();
      expect(entry?.amountCents, o.number).toBe(o.amountCents);
      expect(entry?.date, o.number).toBe(o.paidAt);
      expect(entry?.cityId, o.number).toBe(o.cityId);
    }
  });

  it("keeps entries valid", () => {
    const personIds = new Set(people.map((p) => p.id));
    for (const e of ledgerEntries) {
      expect(Number.isSafeInteger(e.amountCents) && e.amountCents > 0, e.id).toBe(true);
      expect((ledgerCategories[e.type] as readonly string[]).includes(e.category), e.id).toBe(true);
      if (e.personId) expect(personIds.has(e.personId), e.id).toBe(true);
      expect(e.date <= company.today, e.id).toBe(true);
    }
    expect(new Set(ledgerEntries.map((e) => e.id)).size).toBe(ledgerEntries.length);
    expect(dasMeiMonthlyCents).toBeGreaterThan(0);
  });
});

describe("P&L arithmetic", () => {
  const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
    id: "x",
    date: "2026-12-01",
    type: "income",
    category: "services",
    amountCents: 10_000,
    method: "pix",
    description: { ru: "", "pt-BR": "" },
    receipt: true,
    ...over,
  });

  it("keeps investments out of profit but in cash", () => {
    const entries = [
      entry({ id: "a", amountCents: 10_000 }),
      entry({ id: "b", type: "expense", category: "fuel", amountCents: 3_000 }),
      entry({ id: "c", type: "investment", category: "tools", amountCents: 5_000 }),
    ];
    expect(pnlTotals(entries)).toEqual({
      incomeCents: 10_000,
      expenseCents: 3_000,
      investmentCents: 5_000,
      profitCents: 7_000,
      marginPercent: 70,
    });
    expect(cashBalance(1_000, entries, "2026-12-01")).toBe(3_000);
    expect(cashBalance(1_000, entries, "2026-11-30")).toBe(1_000);
  });

  it("has no margin without income", () => {
    expect(pnlTotals([], financePeriods.week).marginPercent).toBeNull();
  });

  it("breakdown rows add up to the period totals for every dimension", () => {
    for (const period of Object.values(financePeriods)) {
      const totals = pnlTotals(ledgerEntries, period);
      for (const d of breakdownDimensions) {
        const rows = breakdown(ledgerEntries, d, period);
        expect(
          rows.reduce((s, r) => s + r.incomeCents, 0),
          d,
        ).toBe(totals.incomeCents);
        expect(
          rows.reduce((s, r) => s + r.expenseCents, 0),
          d,
        ).toBe(totals.expenseCents);
      }
    }
  });

  it("puts the unallocated row last and splits the week by city", () => {
    const rows = breakdown(ledgerEntries, "city", financePeriods.week);
    expect(rows.at(-1)?.key).toBe(UNALLOCATED);
    const blu = rows.find((r) => r.key === "blumenau");
    expect(blu?.incomeCents).toBe(92_000 + 15_000 + 15_000 + 78_400 + 69_000);
    expect(blu?.expenseCents).toBe(21_000 + 9_000);
  });

  it("filters the ledger by type and city, newest first", () => {
    const all = filterLedger(ledgerEntries, "all", "all");
    expect(all).toHaveLength(ledgerEntries.length);
    expect(all[0].date).toBe(company.today);
    const bcIncome = filterLedger(ledgerEntries, "income", "balneario-camboriu");
    expect(bcIncome.every((e) => e.type === "income" && e.cityId === "balneario-camboriu")).toBe(true);
    expect(bcIncome.map((e) => e.orderNumber)).toEqual(["#0147", "#0130", "#0128", "#0126"]);
  });

  it("lists expenses without a receipt", () => {
    expect(missingReceipts(ledgerEntries).map((e) => e.id)).toEqual(["le-18", "le-20"]);
  });

  it("parses amounts typed in pt-BR", () => {
    expect(parseAmountInput("1.180,50")).toBe(118_050);
    expect(parseAmountInput("R$ 98")).toBe(9_800);
    expect(parseAmountInput("98,5")).toBe(9_850);
    expect(parseAmountInput("98.5")).toBe(9_850);
    expect(parseAmountInput("1.180")).toBe(118_000);
    expect(parseAmountInput("0")).toBeNull();
    expect(parseAmountInput("-5")).toBeNull();
    expect(parseAmountInput("12,345")).toBeNull();
    expect(parseAmountInput("abc")).toBeNull();
    expect(parseAmountInput("")).toBeNull();
    expect(parseAmountInput("0,07")).toBe(7);
    expect(parseAmountInput("1.180,1")).toBe(118_010);
    expect(parseAmountInput("900719925474099,91")).toBeNull();
  });
});

describe("labels", () => {
  it("formats a short period range", () => {
    expect(shortRange(financePeriods.week)).toBe("30/11–06/12");
  });
});
