import { describe, expect, it } from "vitest";
import { people } from "@/demo/company";
import { objectives } from "@/demo/goals";
import { weekTasks } from "@/demo/goals-week";
import { averageOkrScore } from "@/demo/selectors";
import {
  averageScore,
  formatKrValue,
  groupByAssignee,
  krProgress,
  nextTaskStatus,
  parseCheckInValue,
  visibleTasks,
} from "./logic";

const krs = objectives.flatMap((o) => o.keyResults);
const kr = (id: string) => krs.find((k) => k.id === id)!;
const yesNo = { yes: "да", no: "нет" };

describe("goals helpers", () => {
  it("formats key results as in the mockup", () => {
    expect(formatKrValue(kr("kr1"), yesNo)).toBe("7 / 25");
    expect(formatKrValue(kr("kr2"), yesNo)).toBe("R$ 812 / R$ 750");
    expect(formatKrValue(kr("kr3"), yesNo)).toBe("31% / 25%");
    expect(formatKrValue(kr("kr7"), yesNo)).toBe("нет");
  });

  it("computes progress and the sprint average score", () => {
    expect(krProgress(kr("kr1"))).toBeCloseTo(0.28);
    expect(krProgress({ current: 3, target: 0 })).toBe(0);
    expect(averageScore(objectives.map((o) => o.score))).toBe(0.53);
    expect(averageScore(objectives.map((o) => o.score))).toBe(averageOkrScore());
    expect(averageScore([])).toBe(0);
  });

  it("cycles task status on click", () => {
    expect(nextTaskStatus("todo")).toBe("in_progress");
    expect(nextTaskStatus("in_progress")).toBe("done");
    expect(nextTaskStatus("scheduled")).toBe("done");
    expect(nextTaskStatus("done")).toBe("todo");
  });

  it("shows everyone's tasks to the owner and own tasks to others", () => {
    expect(visibleTasks(weekTasks, "owner", people)).toHaveLength(8);
    expect(visibleTasks(weekTasks, "manager", people)).toEqual([]);
    expect(visibleTasks(weekTasks, "contractor", people).map((t) => t.id)).toEqual(["t6", "t7"]);
    expect(visibleTasks(weekTasks, "contractor", people, "contractor-ads").map((t) => t.id)).toEqual([
      "t6",
      "t7",
    ]);
    expect(visibleTasks(weekTasks, "contractor", people, "contractor-content").map((t) => t.id)).toEqual([
      "t8",
    ]);
    // An id of another role never opens that person's tasks.
    expect(visibleTasks(weekTasks, "contractor", people, "owner").map((t) => t.id)).toEqual(["t6", "t7"]);
    expect(groupByAssignee(weekTasks).map((g) => [g.assigneeId, g.tasks.length])).toEqual([
      ["owner", 3],
      ["installer-1", 2],
      ["contractor-ads", 2],
      ["contractor-content", 1],
    ]);
  });

  it("parses check-in input in the KR unit", () => {
    expect(parseCheckInValue({ unit: "count" }, "8")).toBe(8);
    expect(parseCheckInValue({ unit: "moneyCents" }, "1.180,50")).toBe(118_050);
    expect(parseCheckInValue({ unit: "boolean" }, "1")).toBe(1);
    expect(parseCheckInValue({ unit: "count" }, "-1")).toBeNull();
    expect(parseCheckInValue({ unit: "count" }, "abc")).toBeNull();
  });
});
