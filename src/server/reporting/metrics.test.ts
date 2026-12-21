import { describe, expect, it } from "vitest";
import { metricDefinitions, metricOf, metricRoles } from "./metrics";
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
  });

  it("an unknown metric names the known ones", () => {
    expect(() => metricOf("cac")).toThrow(ReportingError);
    expect(() => metricOf("cac")).toThrow(/leads, quotes_sent/);
  });
});
