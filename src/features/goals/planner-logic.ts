/**
 * Pure helpers of the Planner plan draft (S-02) and the Friday review (S-03);
 * unit-tested in planner-logic.test.ts.
 */
import type { WeekTask } from "@/demo/goals-week";
import type { KrWeekValues, PlannerTaskDraft } from "@/demo/goals-planner";
import type { AiUsageDay } from "@/demo/ai-usage";
import type { KeyResult, LocalizedText, Order } from "@/demo/types";
import { formatMoneyChange, formatMoneyWhole } from "@/lib/format";

/** What the owner did with one draft; a draft with no entry is still pending. */
export interface DraftDecision {
  status: DraftStatus;
  /** Owner's edit, when made: one text for both languages, like "+ задача". */
  edit?: DraftEdit;
}

export interface DraftEdit {
  title: string;
  krId: string;
  dueDate: string;
}

export type DraftDecisions = Readonly<Record<string, DraftDecision | undefined>>;

export type DraftStatus = "pending" | "approved" | "rejected";

/** A draft row as the plan screen shows it: decision and edit applied. */
export interface DraftRow extends PlannerTaskDraft {
  status: DraftStatus;
  edited: boolean;
}

export function draftRows(drafts: readonly PlannerTaskDraft[], decisions: DraftDecisions): DraftRow[] {
  return drafts.map((d) => {
    const decision = decisions[d.id];
    const edit = decision?.edit;
    const title: LocalizedText = edit ? { ru: edit.title, "pt-BR": edit.title } : d.title;
    return {
      ...d,
      title,
      krId: edit?.krId ?? d.krId,
      dueDate: edit?.dueDate ?? d.dueDate,
      status: decision?.status ?? "pending",
      edited: edit !== undefined,
    };
  });
}

/** "Одобрить все": every pending draft becomes approved (edits kept), decided ones stay. */
export function approveAll(
  drafts: readonly PlannerTaskDraft[],
  decisions: DraftDecisions,
): Record<string, DraftDecision> {
  const next: Record<string, DraftDecision> = {};
  for (const d of drafts) {
    const current = decisions[d.id];
    next[d.id] = !current || current.status === "pending" ? { ...current, status: "approved" } : current;
  }
  return next;
}

export function pendingCount(drafts: readonly PlannerTaskDraft[], decisions: DraftDecisions): number {
  return drafts.filter((d) => (decisions[d.id]?.status ?? "pending") === "pending").length;
}

/**
 * Approved drafts as Goals tasks (`tasks.source = planner_draft`, BACKEND §2):
 * not started, ids prefixed so they never clash with manual tasks.
 */
export function approvedTasks(drafts: readonly PlannerTaskDraft[], decisions: DraftDecisions): WeekTask[] {
  return draftRows(drafts, decisions)
    .filter((r) => r.status === "approved")
    .map((r) => ({
      id: `planner-${r.id}`,
      assigneeId: r.assigneeId,
      krId: r.krId,
      title: r.title,
      status: "todo",
      source: "planner",
    }));
}

/** True when the due day is inside the planning week. */
export function isInWeek(isoDate: string, week: { from: string; to: string }): boolean {
  return isoDate >= week.from && isoDate <= week.to;
}

/** Paid orders counted at a date: paid on or after the sprint start and not later than `asOf`. */
function paidAsOf(orders: readonly Order[], sprintStart: string, asOf: string): Order[] {
  return orders.filter(
    (o) => o.status === "paid" && (o.paidAt ?? "") >= sprintStart && (o.paidAt ?? "") <= asOf,
  );
}

function averageTicket(paid: readonly Order[]): number {
  if (paid.length === 0) return 0;
  const total = paid.reduce((sum, o) => sum + (o.amountCents ?? 0), 0);
  return Math.round(total / paid.length / 100) * 100;
}

/**
 * Paid orders (kr1) and average ticket (kr2) at the start of the reviewed
 * week and at the review, from orders, like Goals counts them today.
 */
export function orderKrWeekValues(
  orders: readonly Order[],
  sprintStart: string,
  week: { from: string },
  reviewDate: string,
): { kr1: KrWeekValues; kr2: KrWeekValues } {
  const before = dayBefore(week.from);
  const startPaid = paidAsOf(orders, sprintStart, before);
  const endPaid = paidAsOf(orders, sprintStart, reviewDate);
  return {
    kr1: { start: startPaid.length, end: endPaid.length },
    kr2: { start: averageTicket(startPaid), end: averageTicket(endPaid) },
  };
}

function dayBefore(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export type DeltaTone = "up" | "down" | "flat";

/** Direction of a KR's weekly change (every sprint KR grows toward its target). */
export function deltaTone(values: KrWeekValues): DeltaTone {
  if (values.end > values.start) return "up";
  if (values.end < values.start) return "down";
  return "flat";
}

/** Cost of the Planner reports on a day, from `ai_usage_daily` (Reports → Расход ИИ). */
export function plannerRunCostCents(days: readonly AiUsageDay[], date: string, connectionId: string): number {
  return days
    .filter((d) => d.date === date && d.model === connectionId)
    .reduce((sum, d) => sum + d.costCents, 0);
}

/** One KR value: "7", "31%", "R$ 812", or the caller's yes/no word for booleans. */
export function formatKrAmount(
  unit: KeyResult["unit"],
  value: number,
  yesNo: { yes: string; no: string },
): string {
  switch (unit) {
    case "count":
      return String(value);
    case "percent":
      return `${value}%`;
    case "moneyCents":
      return formatMoneyWhole(value);
    case "boolean":
      return value >= 1 ? yesNo.yes : yesNo.no;
  }
}

/** Signed weekly change: "+2", "−R$ 138", "0"; empty for yes/no KRs. Percent KRs change in points. */
export function formatKrChange(unit: KeyResult["unit"], values: KrWeekValues): string {
  const diff = values.end - values.start;
  if (unit === "boolean") return "";
  if (diff === 0) return "0";
  if (unit === "moneyCents") return formatMoneyChange(diff);
  const sign = diff > 0 ? "+" : "−";
  return `${sign}${Math.abs(diff)}`;
}
