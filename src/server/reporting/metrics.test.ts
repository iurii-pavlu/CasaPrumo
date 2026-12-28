import { describe, expect, it } from "vitest";
import { metricDefinitions, metricOf, metricRoles, wholeMonths } from "./metrics";
import { reportingViews } from "./registry";
import { ReportingError } from "./run-sql";

describe("metric registry (B-41a-3)", () => {
  it("every metric reads registered views, and its roles may read all of them", () => {
    const names = new Set(reportingViews.map((v) => v.name));
    for (const def of metricDefinitions) {
      expect(names.has(def.value.view)).toBe(true);
      if (def.per) expect(names.has(def.per.view)).toBe(true);
      expect(metricRoles(def).length).toBeGreaterThan(0);
    }
    expect(metricRoles(metricOf("rework_rate"))).toEqual(["owner", "manager"]);
    expect(metricRoles(metricOf("orders_paid"))).toEqual(["owner", "manager", "installer"]);
    for (const key of ["ad_spend", "cac", "roas"])
      expect(metricRoles(metricOf(key))).toEqual(["owner", "manager"]);
  });

  it("an unknown metric names the known ones", () => {
    expect(() => metricOf("cpm")).toThrow(ReportingError);
    expect(() => metricOf("cpm")).toThrow(/leads, quotes_sent/);
  });
});

describe("wholeMonths (B-41b)", () => {
  it("widens a period to the months it touches", () => {
    expect(wholeMonths({ from: "2026-12-10", to: "2026-12-15" })).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(wholeMonths({ from: "2026-11-20", to: "2027-02-03" })).toEqual({
      from: "2026-11-01",
      to: "2027-02-28",
    });
    expect(wholeMonths({ from: "2028-02-01", to: "2028-02-29" })).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
    expect(wholeMonths({ from: "2026-04-01", to: "2026-04-30" })).toEqual({
      from: "2026-04-01",
      to: "2026-04-30",
    });
  });
});
