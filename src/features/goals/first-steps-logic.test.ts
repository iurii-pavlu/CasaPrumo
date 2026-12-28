import { describe, expect, it } from "vitest";
import { demoFirstSteps } from "@/demo/first-steps";
import { averageOkrScore } from "@/demo/selectors";
import { launchPlan } from "@/server/goals/launch-plan";
import type { StepSprint } from "./first-steps-data";
import {
  inReadingOrder,
  isDone,
  isLaterObjective,
  percentOf,
  sprintPhase,
  sprintProgress,
  sprintTitle,
  targetFromInput,
  targetToInput,
  unitOfMetric,
} from "./first-steps-logic";
import { storedCheckInValue } from "./logic";

const [preparation, sprint] = demoFirstSteps.sprints as [StepSprint, StepSprint];

describe("first steps", () => {
  it("counts done key results and leaves «later» ones out of the progress", () => {
    expect(isDone({ current: 5, target: 5, later: false })).toBe(true);
    expect(isDone({ current: 4, target: 5, later: false })).toBe(false);
    expect(isDone({ current: 5, target: 5, later: true })).toBe(false);
    expect(preparation.progress).toMatchObject({ done: 2, total: 3 });
    // Two of the seven are reached: the average ticket and the conversion.
    // The score is the same figure as the OKR score of Goals.
    expect(sprint.progress).toEqual({ done: 2, total: 7, score: averageOkrScore() });
    expect(isLaterObjective(sprint.objectives.at(-1)!)).toBe(true);
    expect(isLaterObjective({ keyResults: [] })).toBe(false);
    expect(sprintProgress([])).toEqual({ done: 0, total: 0, score: 0 });
    // A «later» key result inside a counted objective counts in neither figure.
    const first = sprint.objectives[0]!;
    const waiting = { ...first.keyResults[0]!, id: "waiting", later: true, done: false };
    const withLater = { ...first, keyResults: [...first.keyResults, waiting] };
    expect(sprintProgress([withLater])).toEqual(sprintProgress([first]));
  });

  it("shows 100 % only when everything is reached", () => {
    expect(percentOf(0.996)).toBe(99);
    expect(percentOf(0.29)).toBe(29);
    expect(percentOf(1)).toBe(100);
  });

  it("puts what is under way first and the finished last", () => {
    const at = (id: string, startsOn: string, endsOn: string) => ({ ...sprint, id, startsOn, endsOn });
    const list = [
      at("a", "2026-01-01", "2026-01-31"),
      at("b", "2026-02-01", "2026-02-28"),
      at("c", "2026-03-01", "2026-03-31"),
      at("d", "2026-04-01", "2026-04-30"),
    ];
    expect(inReadingOrder(list, "2026-03-31").map((s) => s.id)).toEqual(["c", "d", "b", "a"]);
    expect(sprintPhase(list[2]!, "2026-03-31")).toBe("now");
    expect(sprintPhase(list[2]!, "2026-04-01")).toBe("over");
    expect(sprintPhase(list[2]!, "2026-02-28")).toBe("ahead");
  });

  it("translates the plan's own sprint names only", () => {
    expect(sprintTitle(launchPlan.preparation.name)["pt-BR"]).toBe("Preparação");
    expect(sprintTitle(launchPlan.sprint.name)["pt-BR"]).toBe("Sprint 1");
    expect(sprintTitle("Outubro")).toEqual({ ru: "Outubro", "pt-BR": "Outubro" });
  });

  it("turns a typed target into the stored unit and back", () => {
    expect(targetFromInput("count", "25")).toBe(25);
    expect(targetFromInput("percent", "25")).toBe(2_500);
    expect(targetFromInput("percent", "101")).toBeNull();
    expect(targetFromInput("moneyCents", "1.250,50")).toBe(125_050);
    expect(targetFromInput("boolean", "")).toBe(1);
    for (const wrong of ["", " ", "0", "-1", "abc"]) expect(targetFromInput("count", wrong)).toBeNull();
    expect(targetToInput({ unit: "moneyCents", target: 75_000 })).toBe("750");
    expect(targetFromInput("moneyCents", targetToInput({ unit: "moneyCents", target: 75_050 }))).toBe(75_050);
  });

  it("knows the unit of a metric and stores a check-in in it", () => {
    expect(unitOfMetric("average_ticket")).toBe("moneyCents");
    expect(unitOfMetric(null)).toBeNull();
    expect(unitOfMetric("unknown")).toBeNull();
    expect(storedCheckInValue({ unit: "percent" }, 31)).toBe(3_100);
    expect(storedCheckInValue({ unit: "count" }, 4)).toBe(4);
    expect(storedCheckInValue({ unit: "count", bound: true }, 4)).toBeNull();
  });
});
