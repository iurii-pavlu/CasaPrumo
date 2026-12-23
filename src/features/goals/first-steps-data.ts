/**
 * What the page «Первые шаги» reads (B-51c, S-03a): every sprint with its
 * objectives and key results, the finished and the future ones included. The
 * same rows, counted values and scores as Goals (`data.ts`), which shows the
 * current sprint only.
 */
import type { KeyResult, LocalizedText } from "@/demo/types";

export interface StepKeyResult extends KeyResult {
  /** The texts as stored, for the owner's form: a language may be empty. */
  texts: { ru: string; pt: string };
  /** The metric the panel counts it by (`METRIC_UNITS`); null when the owner marks it. */
  metric: string | null;
  /** «Позже»: waits for a third party, outside every score. */
  later: boolean;
}

export interface StepObjective {
  id: string;
  area: LocalizedText;
  title: LocalizedText;
  /** The texts as stored, for the owner's form. */
  texts: { ru: string; pt: string };
  /** 0–1: the average of its key results that are not «later». */
  score: number;
  keyResults: readonly StepKeyResult[];
}

export interface StepSprint {
  id: string;
  /** Shown name; the plan's own names are translated, a name the owner typed stays as typed. */
  title: LocalizedText;
  name: string;
  /** First and last day, ISO dates, both included. */
  startsOn: string;
  endsOn: string;
  preparation: boolean;
  objectives: readonly StepObjective[];
}

export interface FirstStepsData {
  /** Today in São Paulo, ISO date. */
  today: string;
  /** By start date. */
  sprints: readonly StepSprint[];
  source: "demo" | "db";
}
