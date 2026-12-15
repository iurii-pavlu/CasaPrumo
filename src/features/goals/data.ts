/**
 * What the Goals screen reads (B-06b): the sprint's objectives with their key
 * results and the week's tasks, loaded on the server from a repository (the
 * demo set or the database). Shapes are the Phase A view models.
 *
 * The Planner (weekly plan draft, Friday review) is AI output and stays on the
 * demo set until Phase E; with the database `planner` is null, so its drafts
 * and links are not mixed into real tasks. Sprint figures, the finance card
 * and the funnel stay on demo until B-06c moves Metrics and Settings.
 */
import type { PlannerTaskDraft } from "@/demo/goals-planner";
import type { WeekTask } from "@/demo/goals-week";
import type { LocalizedText, Objective, Person } from "@/demo/types";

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
}
