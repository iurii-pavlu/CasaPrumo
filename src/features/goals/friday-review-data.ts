/**
 * What the Friday review reads (S-03; B-29b, docs/BACKEND.md §4.15): the
 * week's change of every key result of the current sprint, the week's tasks
 * per person and, when the Planner is connected (Phase E), its run and three
 * insights. Loaded on the server from the demo set or the database.
 */
import type { fridayReview, PlannerRun } from "@/demo/goals-planner";
import type { KeyResult, LocalizedText } from "@/demo/types";

/** A KR at the start and at the end of the week, in the screen's unit; start null when unknown. */
export interface ReviewKrValues {
  /** Null: no check-in before the week, so its value then is not known. */
  start: number | null;
  end: number;
}

/** The week's tasks of one person. */
export interface ReviewPersonTasks {
  assigneeId: string;
  /** "Iurii · Владелец". */
  line: LocalizedText;
  done: number;
  total: number;
}

export interface FridayReviewData {
  /** Monday to Sunday of the review week, ISO dates. */
  week: { from: string; to: string };
  /** The current sprint's key results, in their order on Goals. */
  keyResults: readonly KeyResult[];
  /** Start and end of the week for each KR, by id. */
  values: Readonly<Record<string, ReviewKrValues>>;
  tasks: readonly ReviewPersonTasks[];
  /** The Planner's run and insights; null while the Planner is not connected. */
  planner: { run: PlannerRun; insights: (typeof fridayReview)["insights"] } | null;
  /** "db": the check-ins of the review are saved on the server. */
  source: "demo" | "db";
}
