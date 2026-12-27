import { describe, expect, it } from "vitest";
import { isMetricKey, metricOfGoal, metricRegistry } from "@/features/metrics/definitions";
import { MIN_N } from "@/features/metrics/logic";
import { BOUND_METRICS } from "@/server/goals/metric-values";
import { metricDefinitions, metricRoles, MIN_N as QUERY_MIN_N } from "@/server/reporting/metrics";
import { reportingViews } from "@/server/reporting/registry";

const registry = new Map<string, (typeof metricRegistry)[number]>(metricRegistry.map((m) => [m.key, m]));

describe("metric registry (C-11, BACKEND §20.1)", () => {
  it("has each metric once, with a name in both languages", () => {
    expect(registry.size).toBe(metricRegistry.length);
    for (const m of metricRegistry) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]{1,39}$/);
      expect(m.name.ru.trim(), m.key).not.toBe("");
      expect(m.name["pt-BR"].trim(), m.key).not.toBe("");
    }
  });

  it("says of every query_metrics metric what the code really does: view, unit, cases, readers", () => {
    for (const def of metricDefinitions) {
      const m = registry.get(def.key);
      expect(m, def.key).toBeDefined();
      expect({
        key: def.key,
        view: m!.formulaView,
        unit: m!.unit,
        minN: m!.minN,
        ownerOnly: m!.ownerOnly,
      }).toEqual({
        key: def.key,
        view: def.value.view,
        unit: def.unit,
        minN: def.per ? QUERY_MIN_N : null,
        ownerOnly: !metricRoles(def).includes("manager"),
      });
    }
  });

  it("greys a figure at the number of cases the screen uses", () => {
    for (const m of metricRegistry) if (m.minN !== null) expect(m.minN, m.key).toBe(MIN_N);
  });

  it("names a view or a table that exists", () => {
    const known = new Set([...reportingViews.map((v) => v.name), "metric_events", "order_margins"]);
    for (const m of metricRegistry) if (m.formulaView) expect(known, m.key).toContain(m.formulaView);
  });

  it("keeps every margin and profit figure for the owner alone (§4.5)", () => {
    const ownerOnly = metricRegistry.filter((m) => m.ownerOnly).map((m) => m.key as string);
    expect(ownerOnly.sort()).toEqual([
      "gross_margin",
      "ltv",
      "margin_to_cac",
      "net_profit",
      "order_margin",
      "order_margin_rate",
      "payback_orders",
    ]);
  });

  it("knows the metric of every key result, also under its older name", () => {
    for (const key of BOUND_METRICS) expect(metricOfGoal(key), key).not.toBeNull();
    expect(metricOfGoal("paid_orders")).toBe("orders_paid");
    expect(metricOfGoal("lead_to_agreed_quote")).toBe("lead_to_agreed_quote");
    expect(metricOfGoal("constructor")).toBeNull();
    expect(isMetricKey("cpm")).toBe(false);
  });
});
