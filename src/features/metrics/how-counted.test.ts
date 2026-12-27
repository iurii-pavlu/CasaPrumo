import { describe, expect, it } from "vitest";
import pt from "@/i18n/messages/pt-BR/metrics.json";
import ru from "@/i18n/messages/ru/metrics.json";
import { metricRegistry } from "./definitions";

describe("«Как считается» (C-11)", () => {
  it("explains only metrics of the registry, in both languages", () => {
    const registry = new Set<string>(metricRegistry.map((m) => m.key));
    for (const key of Object.keys(ru.metrics.how.formula)) expect(registry, key).toContain(key);
    expect(Object.keys(pt.metrics.how.formula)).toEqual(Object.keys(ru.metrics.how.formula));
  });

  it("explains every metric of the registry that something counts and Metrics can show", () => {
    // Read by the agents only: no number of the screen shows them.
    const notOnScreen = [
      "active_partners",
      "gross_margin",
      "net_profit",
      "open_cases",
      "roas",
      "task_completion_rate",
    ];
    const missing = metricRegistry
      .filter((m) => m.formulaView !== null && !(m.key in ru.metrics.how.formula))
      .map((m) => m.key);
    expect(missing.sort()).toEqual(notOnScreen);
  });
});
