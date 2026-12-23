import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { launchPlan } from "./launch-plan";
import { METRIC_UNITS, sprintCountsUntil } from "./metric-values";

const objectives = [...launchPlan.preparation.objectives, ...launchPlan.sprint.objectives];
const keyResults = objectives.flatMap((o) => o.keyResults);

describe("The launch plan (docs/OKR.md, B-51)", () => {
  it("has the plan's objectives and key results, the «later» ones outside the score", () => {
    const scored = objectives.filter((o) => o.keyResults.some((kr) => !kr.later));
    expect(scored).toHaveLength(6);
    expect(keyResults.filter((kr) => !kr.later)).toHaveLength(12);
    expect(keyResults.filter((kr) => kr.later)).toHaveLength(3);
    // An objective is either scored or waits as a whole.
    for (const o of objectives) expect(new Set(o.keyResults.map((kr) => kr.later ?? false)).size).toBe(1);
  });

  it("is written in both languages, with whole targets in the unit of each metric", () => {
    for (const text of objectives.flatMap((o) => [o.areaRu, o.areaPt, o.ru, o.pt]))
      expect(text.trim().length).toBeGreaterThan(0);
    for (const kr of keyResults) {
      for (const text of [kr.ru, kr.pt]) {
        expect(text.trim()).toBe(text);
        expect(text.length).toBeLessThanOrEqual(200);
      }
      expect(Number.isInteger(kr.target) && kr.target > 0).toBe(true);
      if (kr.unit === "boolean") expect(kr.target).toBe(1);
      if (kr.metric) expect(METRIC_UNITS[kr.metric]).toBe(kr.unit);
    }
  });

  it("has the targets of docs/OKR.md, in its order", () => {
    const targets = readFileSync("docs/OKR.md", "utf8")
      .split("\n")
      .filter((row) => /^\| [PS]\d\.\d \|/.test(row))
      .map((row) => row.split("|")[3]!.trim());
    const plan = keyResults
      .filter((kr) => !kr.later)
      .map((kr) =>
        kr.unit === "boolean"
          ? "yes"
          : String(kr.unit === "percent" || kr.unit === "moneyCents" ? kr.target / 100 : kr.target),
      );
    expect(plan).toEqual(targets);
  });
});

describe("How long a sprint counts", () => {
  it("counts up to now, and stops with its last São Paulo day", () => {
    const now = new Date("2027-03-10T23:00:00-03:00");
    expect(sprintCountsUntil("2027-03-10", now)).toBe(now);
    expect(sprintCountsUntil("2027-03-10", new Date("2027-03-11T09:00:00-03:00")).toISOString()).toBe(
      "2027-03-11T02:59:59.999Z",
    );
  });
});
