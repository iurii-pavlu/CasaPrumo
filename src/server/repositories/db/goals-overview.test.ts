import { describe, expect, it } from "vitest";
import { demoGoalsOverview, withoutFinance } from "@/features/goals/data";
import { cityStages, lastFullWeek, sprintPosition } from "./goals-overview";

const city = (id: string, slug: string, name: string, launched: boolean) => ({
  id,
  slug,
  code: slug.slice(0, 3).toUpperCase(),
  name,
  launched,
});

describe("Goals overview from the database", () => {
  it("places today in the sprint: number by start date, day clamped to the sprint", () => {
    const first = { startsOn: "2026-11-26", endsOn: "2027-01-24" };
    const second = { startsOn: "2027-01-25", endsOn: "2027-03-25" };
    expect(sprintPosition([first, second], first, "2026-12-07")).toEqual({
      number: 1,
      startDate: "2026-11-26",
      day: 12,
      length: 60,
    });
    expect(sprintPosition([first, second], second, "2027-01-10").day).toBe(0);
    expect(sprintPosition([first, second], first, "2027-02-01").day).toBe(60);
  });

  it("does not number the preparation before a sprint (B-51b)", () => {
    const preparation = { startsOn: "2026-12-28", endsOn: "2027-01-09", isPreparation: true };
    const sprint = { startsOn: "2027-01-10", endsOn: "2027-03-10", isPreparation: false };
    expect(sprintPosition([preparation, sprint], preparation, "2026-12-29")).toEqual({
      number: 0,
      startDate: "2026-12-28",
      day: 2,
      length: 13,
      preparation: true,
    });
    expect(sprintPosition([preparation, sprint], sprint, "2027-01-10")).toEqual({
      number: 1,
      startDate: "2027-01-10",
      day: 1,
      length: 60,
    });
  });

  it("takes the last full Monday–Sunday week", () => {
    expect(lastFullWeek("2026-12-07")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(lastFullWeek("2026-12-13")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
  });

  it("puts the first stage with an unlaunched city next and later stages after it", () => {
    const cities = [
      city("1", "blumenau", "Blumenau", true),
      city("2", "itajai", "Itajaí", false),
      city("3", "florianopolis", "Florianópolis", false),
      city("4", "itapema", "Itapema", false),
    ];
    const stages = [
      { name: "Stage 3", cityIds: ["3"] },
      { name: "Stage 1", cityIds: ["1"] },
      { name: "Stage 2", cityIds: ["2", "4"] },
    ];
    expect(cityStages(cities, stages)).toEqual([
      { id: "blumenau", code: "BLU", status: "active" },
      { id: "itajai", code: "ITA", status: "locked", launchConditionKey: "okrAndProfit" },
      { id: "itapema", code: "ITA", status: "locked", launchConditionKey: "okrAndProfit" },
      { id: "florianopolis", code: "FLO", status: "locked", launchConditionKey: "later" },
    ]);
    // Without stage rows every unlaunched city is next.
    expect(cityStages(cities, []).filter((c) => c.launchConditionKey === "okrAndProfit")).toHaveLength(3);
  });

  it("drops the money figures for roles that do not see Finance", () => {
    const data = withoutFinance({ overview: demoGoalsOverview } as Parameters<typeof withoutFinance>[0]);
    expect(data.overview.sprintProfitCents).toBeNull();
    expect(data.overview.financeWeek).toBeNull();
    expect(data.overview.sprintFunnel).toEqual(demoGoalsOverview.sprintFunnel);
  });
});
