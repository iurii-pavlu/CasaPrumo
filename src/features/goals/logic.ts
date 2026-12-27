/** Pure helpers of Goals (S-01); unit-tested in logic.test.ts. */
import type { TaskStatus, WeekTask } from "@/demo/goals-week";
import type { KeyResult, Person, Role } from "@/demo/types";
import { formatMoneyWhole } from "@/lib/format";

/** Share of the target reached, 0 when there is no target. */
export function krProgress(kr: Pick<KeyResult, "current" | "target">): number {
  return kr.target > 0 ? kr.current / kr.target : 0;
}

/** "7 / 25", "31% / 25%", "R$ 812 / R$ 750"; booleans get the caller's yes/no word. */
export function formatKrValue(kr: KeyResult, yesNo: { yes: string; no: string }): string {
  switch (kr.unit) {
    case "count":
      return `${kr.current} / ${kr.target}`;
    case "percent":
      return `${kr.current}% / ${kr.target}%`;
    case "moneyCents":
      return `${formatMoneyWhole(kr.current)} / ${formatMoneyWhole(kr.target)}`;
    case "boolean":
      return kr.current >= 1 ? yesNo.yes : yesNo.no;
  }
}

const cycle: Record<TaskStatus, TaskStatus> = {
  todo: "in_progress",
  in_progress: "done",
  scheduled: "done",
  done: "todo",
};

/** Clicking a task moves it on: not started → in progress → done → not started. */
export function nextTaskStatus(status: TaskStatus): TaskStatus {
  return cycle[status];
}

/** Owner sees everyone's tasks; manager and contractor see their own only (docs/03_screens.md §8). */
export function visibleTasks(
  tasks: readonly WeekTask[],
  role: Role,
  people: readonly Person[],
  personId?: string,
): WeekTask[] {
  if (role === "owner") return [...tasks];
  // `personId` picks one of several people with the role (the ad and the content contractor).
  const me = people.find((p) => p.role === role && p.id === personId) ?? people.find((p) => p.role === role);
  return me ? tasks.filter((t) => t.assigneeId === me.id) : [];
}

/** Groups tasks by assignee, keeping the order people first appear in. */
export function groupByAssignee(tasks: readonly WeekTask[]): { assigneeId: string; tasks: WeekTask[] }[] {
  const groups = new Map<string, WeekTask[]>();
  for (const task of tasks) groups.set(task.assigneeId, [...(groups.get(task.assigneeId) ?? []), task]);
  return [...groups].map(([assigneeId, list]) => ({ assigneeId, tasks: list }));
}

/** Average OKR score of the objectives, two decimals. */
export function averageScore(scores: readonly number[]): number {
  if (scores.length === 0) return 0;
  return Math.round((scores.reduce((s, x) => s + x, 0) / scores.length) * 100) / 100;
}

/** A check-in's value as the server stores it (31% = 3100 basis points); null for a counted key result. */
export function storedCheckInValue(kr: Pick<KeyResult, "unit" | "bound">, value: number): number | null {
  if (kr.bound) return null;
  return kr.unit === "percent" ? Math.round(value * 100) : value;
}

/** Converts what the owner types in a check-in to the KR's stored unit (money in cents). */
export function parseCheckInValue(kr: Pick<KeyResult, "unit">, input: string): number | null {
  const n = Number(input.replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0) return null;
  if (kr.unit === "moneyCents") return Math.round(n * 100);
  if (kr.unit === "boolean") return n >= 1 ? 1 : 0;
  return Math.round(n);
}
