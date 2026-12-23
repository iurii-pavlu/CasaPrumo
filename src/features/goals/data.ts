/**
 * What the Goals screen reads (B-06b): the sprint's objectives with their key
 * results and the week's tasks, loaded on the server from a repository (the
 * demo set or the database). Shapes are the Phase A view models.
 *
 * The Planner (weekly plan draft, Friday review) is AI output and stays on the
 * demo set until Phase E; with the database `planner` is null, so its drafts
 * and links are not mixed into real tasks. The sprint card, the city map, the
 * week's finance card and the funnel line read `overview` (B-06c).
 */
import { cities, company, financeWeek, sprintProfitCents } from "@/demo/company";
import type { PlannerTaskDraft } from "@/demo/goals-planner";
import { sprintFunnel, type WeekTask } from "@/demo/goals-week";
import type { City, FinanceWeek, LocalizedText, Objective, Person } from "@/demo/types";

/** Sprint card, city map, the week's finance and the funnel line of S-01. */
export interface GoalsOverview {
  /**
   * The current sprint: its number, first day, today's day in it and its length in days.
   * `preparation`: the days before a sales sprint (B-51), not numbered and never counted for the
   * launch of new cities.
   */
  sprint: { number: number; startDate: string; day: number; length: number; preparation?: true };
  /** Cities by stage: launched ones are active; the next stage waits on OKR and profit. */
  cities: readonly City[];
  /** Profit since the sprint started (launch condition); null for roles that do not see Finance. */
  sprintProfitCents: number | null;
  /** Income and costs of the last full week; null for roles that do not see Finance. */
  financeWeek: FinanceWeek | null;
  /** Contacts and agreed quotes since the sprint started (line under the funnel objective). */
  sprintFunnel: { contacts: number; agreedQuotes: number };
  /** The objective the funnel line goes under; null hides the line. */
  funnelObjectiveId: string | null;
}

export interface GoalsData {
  /** Objectives of the current sprint, in their order on the screen. */
  objectives: readonly Objective[];
  /** Tasks of the week. */
  weekTasks: readonly WeekTask[];
  /** The planning week shown in the tasks header, ISO dates. */
  week: { from: string; to: string };
  /** People tasks can be assigned to (role filter of the task list). */
  people: readonly Person[];
  /** Line under each person's name in the task list, by person id. */
  assigneeLines: Readonly<Record<string, LocalizedText>>;
  /** Avatar initials, by person id. */
  assigneeInitials: Readonly<Record<string, string>>;
  /** Short KR names for "KR: …" under each task, by KR id. */
  krShortLabels: Readonly<Record<string, LocalizedText>>;
  /** Planner drafts of the week (AI output); null when the Planner is not connected. */
  planner: { drafts: readonly PlannerTaskDraft[] } | null;
  overview: GoalsOverview;
  /** "db" when the goals come from the database: a check-in is saved on the server (B-28b). */
  source?: "demo" | "db";
}

/** The demo set's overview (Phase A figures). */
export const demoGoalsOverview: GoalsOverview = {
  sprint: company.sprint,
  cities,
  sprintProfitCents,
  financeWeek,
  sprintFunnel,
  funnelObjectiveId: "o2",
};

/** The overview without the money figures, for roles that do not see Finance. */
export function withoutFinance(data: GoalsData): GoalsData {
  return { ...data, overview: { ...data.overview, sprintProfitCents: null, financeWeek: null } };
}
