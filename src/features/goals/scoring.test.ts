import { describe, expect, it } from "vitest";
import { objectives } from "@/demo/goals";
import { krScoreBp, objectiveScoreBp } from "./scoring";

describe("OKR scoring (B-28)", () => {
  it("scores a KR as its capped share of the target", () => {
    expect(krScoreBp("count", 7, 25)).toBe(2800);
    expect(krScoreBp("moneyCents", 81_200, 75_000)).toBe(10_000);
    expect(krScoreBp("percent", 3100, 2500)).toBe(10_000);
    expect(krScoreBp("count", 0, 15)).toBe(0);
    expect(krScoreBp("count", 4, 0)).toBe(10_000);
    expect(krScoreBp("boolean", 1, 1)).toBe(10_000);
    expect(krScoreBp("boolean", 0, 1)).toBe(0);
  });

  it("averages an objective's KRs, and gives the demo scores of Phase A", () => {
    expect(objectiveScoreBp([])).toBeNull();
    expect(objectiveScoreBp([2800, 10_000])).toBe(6400);
    for (const o of objectives) {
      const scored = objectiveScoreBp(o.keyResults.map((kr) => krScoreBp(kr.unit, kr.current, kr.target)));
      expect(Math.abs((scored ?? 0) / 10_000 - o.score)).toBeLessThan(0.01);
    }
  });
});
