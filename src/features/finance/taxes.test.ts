import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import { ledgerEntries, taxRule, type LedgerEntry } from "@/demo/finance";
import {
  annualDeclarationDue,
  dasDueDate,
  dasSchedule,
  nextBusinessDay,
  nextMonth,
  revenueLimitFor,
  revenueLimitUsage,
} from "./taxes";

const dasPayment = (date: string): LedgerEntry => ({
  id: `tax-${date}`,
  date,
  type: "expense",
  category: "taxes",
  amountCents: 8_605,
  method: "boleto",
  description: { ru: "DAS", "pt-BR": "DAS" },
  receipt: true,
});

describe("taxes", () => {
  it("rolls months over the year end", () => {
    expect(nextMonth("2026-11")).toBe("2026-12");
    expect(nextMonth("2026-12")).toBe("2027-01");
  });

  it("moves a weekend due date to Monday", () => {
    expect(nextBusinessDay("2026-12-19")).toBe("2026-12-21"); // Saturday
    expect(nextBusinessDay("2026-12-20")).toBe("2026-12-21"); // Sunday
    expect(nextBusinessDay("2027-01-20")).toBe("2027-01-20"); // Wednesday
  });

  it("puts the DAS on day 20 of the next month", () => {
    expect(dasDueDate(taxRule, "2026-11")).toBe("2026-12-21");
    expect(dasDueDate(taxRule, "2026-12")).toBe("2027-01-20");
  });

  it("lists November as due and December as accruing on 07/12", () => {
    expect(dasSchedule(taxRule, company.today, ledgerEntries)).toEqual([
      { competence: "2026-11", dueDate: "2026-12-21", amountCents: 8_605, status: "due" },
      { competence: "2026-12", dueDate: "2027-01-20", amountCents: 8_605, status: "accruing" },
    ]);
  });

  it("marks a DAS overdue after its due date and paid once a tax expense is booked", () => {
    expect(dasSchedule(taxRule, "2026-12-22", ledgerEntries)[0].status).toBe("overdue");
    const paid = dasSchedule(taxRule, "2026-12-22", [...ledgerEntries, dasPayment("2026-12-15")]);
    expect(paid.map((r) => r.status)).toEqual(["paid", "accruing"]);
    // A payment inside the competence month does not pay that month's DAS.
    expect(dasSchedule(taxRule, "2026-12-10", [dasPayment("2026-11-28")])[0].status).toBe("due");
  });

  it("measures the year's income against the proportional ceiling of the opening year", () => {
    // MEI opened 11/2026: R$ 6.750 × 2 months = R$ 13.500.
    expect(revenueLimitUsage(taxRule, ledgerEntries, company.today)).toEqual({
      year: 2026,
      revenueCents: 779_000,
      limitCents: 1_350_000,
      usedPercent: 58,
      remainingCents: 571_000,
      firstYearMonths: 2,
    });
  });

  it("uses the full yearly ceiling after the opening year and caps the proportional one", () => {
    expect(revenueLimitFor(taxRule, 2027)).toEqual({ limitCents: 8_100_000, firstYearMonths: null });
    expect(revenueLimitFor({ ...taxRule, firstCompetence: "2026-01" }, 2026)).toEqual({
      limitCents: 8_100_000,
      firstYearMonths: 12,
    });
    expect(revenueLimitFor({ ...taxRule, firstCompetence: "2026-07" }, 2026).limitCents).toBe(4_050_000);
  });

  it("sets the yearly declaration for 31/05 of the next year", () => {
    expect(annualDeclarationDue(taxRule, 2026)).toBe("2027-05-31");
  });
});
