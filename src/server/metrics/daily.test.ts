import { describe, expect, it } from "vitest";
import { metricRegistry } from "@/features/metrics/definitions";
import { daysOf, figureOf, metricsByDay, metricsOfNow } from "./daily";
import { monthsOf } from "./values";

describe("daily metric values (C-13)", () => {
  it("stores every metric the registry can count, but for four that have no value of a day", () => {
    const stored = new Set<string>([...metricsByDay, ...metricsOfNow]);
    const counted = metricRegistry.filter((m) => m.formulaView !== null).map((m) => m.key as string);
    // By month (v_pnl), different for each person who asks (own tasks), and made of two stored ones.
    expect(counted.filter((key) => !stored.has(key)).sort()).toEqual([
      "gross_margin",
      "margin_to_cac",
      "net_profit",
      "task_completion_rate",
    ]);
    expect([...stored].filter((key) => !counted.includes(key))).toEqual([]);
    expect(stored.size).toBe(metricsByDay.length + metricsOfNow.length);
  });

  it("rounds a figure as query_metrics does and keeps the unknown empty", () => {
    const cases = [
      ["leads", 4, null, 4],
      ["lead_to_agreed_quote", 1, 3, 33.3],
      ["cac", 20_001, 5, 4_000],
      ["roas", 230_000, 20_001, 11.5],
      ["order_margin", -150, 4, -37],
      // No lead, no order paid, no spend entered (not known), spend entered as zero (R$ 0).
      ["lead_to_agreed_quote", 1, 0, null],
      ["cac", 20_001, 0, null],
      ["cac", null, 2, null],
      ["cac", 0, 2, 0],
      ["ad_spend", null, null, null],
      ["ad_spend", 0, null, 0],
    ] as const;
    for (const [metric, numerator, denominator, value] of cases)
      expect(figureOf({ metric, numerator, denominator }), `${metric} ${numerator}/${denominator}`).toBe(
        value,
      );
  });

  it("walks the days and months of a range, both ends included", () => {
    expect(daysOf({ from: "2027-02-27", to: "2027-03-01" })).toEqual([
      "2027-02-27",
      "2027-02-28",
      "2027-03-01",
    ]);
    expect(monthsOf({ from: "2026-11-24", to: "2027-01-16" })).toEqual([
      { from: "2026-11-24", to: "2026-11-30" },
      { from: "2026-12-01", to: "2026-12-31" },
      { from: "2027-01-01", to: "2027-01-16" },
    ]);
    expect(monthsOf({ from: "2027-01-16", to: "2027-01-16" })).toEqual([
      { from: "2027-01-16", to: "2027-01-16" },
    ]);
  });
});
