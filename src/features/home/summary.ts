/**
 * The Home summary (S-00, H-01): what the owner or a manager needs in front of
 * them, in one small object. It is counted on the server from the same data the
 * sections load, with the sections' own rules, so a figure here always equals
 * the figure behind its link, and only the summary reaches the browser.
 *
 * A source is null when the person may not see its section: every block and
 * every alert made from it is then absent, not hidden.
 */
import type { JobStatus } from "@/demo/jobs";
import type { AccessStatus, CityId, LocalizedText, Person } from "@/demo/types";
import { cashBalance, cashChangeOn, pnlTotals, type Period } from "@/features/finance/logic";
import { daysUntil } from "@/features/finance/payouts";
import type { FinanceData } from "@/features/finance/data";
import type { GoalsData, GoalsOverview } from "@/features/goals/data";
import { averageScore, formatKrValue } from "@/features/goals/logic";
import { FULL_SCORE_BP, krScoreBp } from "@/features/goals/scoring";
import type { JobsData } from "@/features/jobs/data";
import { accessPending, jobsOn } from "@/features/jobs/logic";
import { slaState } from "@/features/orders/cases";
import type { OrdersData } from "@/features/orders/data";
import { followUpQueue } from "@/features/orders/follow-ups";
import { averageTicketSince, paidSince, type OrdersKpi } from "@/features/orders/kpi";
import { sumCents } from "@/lib/money";

export interface HomeSources {
  /** São Paulo day and moment, ISO. */
  today: string;
  now: string;
  /** Whose tasks «Мои задачи» shows. */
  personId: string;
  orders: { data: OrdersData; kpi: OrdersKpi } | null;
  jobs: JobsData | null;
  finance: FinanceData | null;
  goals: GoalsData | null;
}

export type AlertKind =
  | "casesOverdue"
  | "unmatchedPix"
  | "unpaid"
  | "payoutsDue"
  | "unaccrued"
  | "followUps"
  | "newLeads"
  | "accessPending"
  | "casesOpen";

export interface HomeAlert {
  kind: AlertKind;
  tone: "red" | "amber";
  count: number;
  /** The money behind it; absent when there is none or the person may not see it. */
  cents?: number;
  href: string;
}

export interface HomeJob {
  id: string;
  time: string;
  title: LocalizedText;
  cityId: CityId;
  installer: LocalizedText | null;
  status: JobStatus;
  accessStatus: AccessStatus;
}

export interface HomeKr {
  id: string;
  label: LocalizedText;
  value: string;
  /** Share of the target reached, 0–1. */
  score: number;
}

export interface HomeSummary {
  today: string;
  alerts: HomeAlert[];
  jobs: { today: HomeJob[]; tomorrow: number } | null;
  money: {
    cashCents: number;
    changeTodayCents: number;
    /** False until the owner enters the opening cash: the balance then starts at zero. */
    openingStored: boolean;
    month: Period;
    incomeCents: number;
    profitCents: number;
  } | null;
  sales: {
    leads: { count: number; change: number };
    quotes: { count: number; cents: number };
    conversion: { agreed: number; leads: number; targetPercent: number | null };
    paidOrders: { count: number; target: number | null };
    averageTicket: { cents: number; targetCents: number | null };
  } | null;
  sprint: {
    position: GoalsOverview["sprint"];
    /** Average score of the objectives, 0–1. */
    score: number;
    /** Where an even pace would be today, 0–1. */
    pace: number;
    keyResults: number;
    /** Key results below the pace, the furthest behind first; at most `MAX_BEHIND`. */
    behind: HomeKr[];
    behindCount: number;
  } | null;
  tasks: { open: { id: string; title: LocalizedText }[]; openCount: number; total: number } | null;
}

/** A payout enters the alerts this many days before its date. */
export const PAYOUT_NOTICE_DAYS = 3;
export const MAX_BEHIND = 3;
export const MAX_TASKS = 5;

const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Orders whose work is done and whose money has not come in full. */
function unpaidAlert(s: HomeSources): HomeAlert[] {
  const closed = new Set(
    (s.orders?.data.orders ?? [])
      .filter((o) => o.status === "paid" || o.status === "lost")
      .map((o) => o.number),
  );
  const waiting = new Map(
    (s.jobs?.jobs ?? [])
      .filter((j) => j.status === "awaiting_pix" && !closed.has(j.orderNumber))
      .map((j) => [j.orderNumber, j]),
  );
  const late = [...waiting.values()].some((j) => j.date < s.today);
  // With the database the owner's orders say what each still owes, part payments counted (B-27c).
  const exact = s.finance && s.orders?.data.onServer;
  const due = exact
    ? Object.values(s.orders!.data.payments)
        .filter((p) => p.stage === "due")
        .map((p) => p.dueCents)
    : null;
  const count = due ? due.length : waiting.size;
  if (count === 0) return [];
  // Without those totals an amount could count money already received, so only the demo adds the jobs up.
  const cents = due
    ? sumCents(due)
    : s.finance
      ? sumCents([...waiting.values()].map((j) => j.amountCents))
      : undefined;
  return [
    {
      kind: "unpaid",
      tone: late ? "red" : "amber",
      count,
      ...(cents !== undefined && { cents }),
      href: s.jobs ? "/jobs" : "/orders",
    },
  ];
}

function orderAlerts(s: HomeSources): HomeAlert[] {
  if (!s.orders) return [];
  const { data } = s.orders;
  const states = data.cases.map((c) => slaState(c, s.now));
  const overdue = states.filter((x) => x === "overdue").length;
  const open = states.filter((x) => x !== "resolved").length - overdue;
  const followUps = followUpQueue(data.followUps, data.orders, s.today).pendingToday;
  const leads = data.orders.filter((o) => o.status === "new_lead").length;
  const alert = (kind: AlertKind, tone: HomeAlert["tone"], count: number, href: string): HomeAlert[] =>
    count > 0 ? [{ kind, tone, count, href }] : [];
  return [
    ...alert("casesOverdue", "red", overdue, "/orders?tab=cases"),
    ...alert("followUps", "amber", followUps, "/orders?tab=follow-ups"),
    ...alert("newLeads", "amber", leads, "/orders"),
    ...alert("casesOpen", "amber", open, "/orders?tab=cases"),
  ];
}

function financeAlerts(s: HomeSources): HomeAlert[] {
  if (!s.finance) return [];
  const { ledger, unmatchedPix, payouts, unaccrued = [] } = s.finance;
  const alerts: HomeAlert[] = [];
  if (unmatchedPix.length > 0) {
    const entries = new Map(ledger.map((e) => [e.id, e.amountCents]));
    const amounts = unmatchedPix.map((p) => entries.get(p.ledgerEntryId));
    alerts.push({
      kind: "unmatchedPix",
      tone: "red",
      count: unmatchedPix.length,
      // Every Pix has its ledger row; if one ever has not, no sum is better than a wrong one.
      ...(amounts.every((a) => a !== undefined) && { cents: sumCents(amounts as number[]) }),
      href: "/finance?tab=pix",
    });
  }
  const due = payouts.filter(
    (p) => p.status === "due" && p.accruedCents > 0 && daysUntil(s.today, p.dueDate) <= PAYOUT_NOTICE_DAYS,
  );
  if (due.length > 0)
    alerts.push({
      kind: "payoutsDue",
      tone: due.some((p) => p.dueDate < s.today) ? "red" : "amber",
      count: due.length,
      cents: sumCents(due.map((p) => p.accruedCents)),
      href: "/finance?tab=payouts",
    });
  if (unaccrued.length > 0)
    alerts.push({
      kind: "unaccrued",
      tone: "amber",
      count: unaccrued.length,
      href: "/finance?tab=payouts",
    });
  return alerts;
}

function accessAlert(s: HomeSources): HomeAlert[] {
  const soon = [s.today, nextDay(s.today)];
  const pending = accessPending(s.jobs?.jobs ?? []).filter((j) => soon.includes(j.date));
  return pending.length > 0
    ? [{ kind: "accessPending", tone: "amber", count: pending.length, href: "/jobs" }]
    : [];
}

const alertOrder: readonly AlertKind[] = [
  "casesOverdue",
  "unmatchedPix",
  "unpaid",
  "payoutsDue",
  "unaccrued",
  "accessPending",
  "followUps",
  "newLeads",
  "casesOpen",
];

function jobsBlock(jobs: JobsData, today: string): HomeSummary["jobs"] {
  const nameOf = (id: string) => jobs.people.find((p) => p.id === id)?.displayName ?? null;
  return {
    today: jobsOn(jobs.jobs, today)
      .toSorted((a, b) => a.time.localeCompare(b.time))
      .map((j) => ({
        id: j.id,
        time: j.time,
        title: j.title,
        cityId: j.cityId,
        installer: nameOf(j.installerId),
        status: j.status,
        accessStatus: j.accessStatus,
      })),
    tomorrow: jobsOn(jobs.jobs, nextDay(today)).length,
  };
}

function moneyBlock({ ledger, calendar }: FinanceData): HomeSummary["money"] {
  const { openingCash, periods, today } = calendar;
  const month = pnlTotals(ledger, periods.month);
  return {
    cashCents: cashBalance(
      openingCash.cents,
      ledger.filter((e) => e.date >= openingCash.on),
      today,
    ),
    changeTodayCents: cashChangeOn(ledger, today),
    openingStored: openingCash.stored,
    month: periods.month,
    incomeCents: month.incomeCents,
    profitCents: month.profitCents,
  };
}

function salesBlock({ data, kpi }: NonNullable<HomeSources["orders"]>): HomeSummary["sales"] {
  const waiting = data.orders.filter((o) => o.status === "quote_sent");
  return {
    leads: { count: kpi.leadsThisWeek.count, change: kpi.leadsThisWeek.changeVsLastWeek },
    quotes: { count: waiting.length, cents: sumCents(waiting.map((o) => o.amountCents ?? 0)) },
    conversion: {
      agreed: kpi.funnel7d.agreed,
      leads: kpi.funnel7d.leads,
      targetPercent: kpi.targets.conversionPercent,
    },
    paidOrders: {
      count: paidSince(data.orders, kpi.sprintStart).length,
      target: kpi.targets.paidOrders,
    },
    averageTicket: {
      cents: averageTicketSince(data.orders, kpi.sprintStart),
      targetCents: kpi.targets.averageTicketCents,
    },
  };
}

function sprintBlock({ objectives, overview }: GoalsData): HomeSummary["sprint"] {
  const { sprint } = overview;
  if (sprint.length === 0) return null;
  // As the morning digest: the days already over, so a key result is not late on the first morning.
  const pace = Math.max(sprint.day - 1, 0) / sprint.length;
  const scored = objectives
    .flatMap((o) => o.keyResults)
    .map((kr) => ({ kr, score: krScoreBp(kr.unit, kr.current, kr.target) / FULL_SCORE_BP }));
  // A yes/no result has no pace: it is done or not yet.
  const behind = scored
    .filter(({ kr, score }) => kr.unit !== "boolean" && score < pace)
    .toSorted((a, b) => a.score - b.score);
  return {
    position: sprint,
    score: averageScore(objectives.map((o) => o.score)),
    pace,
    keyResults: scored.length,
    behind: behind.slice(0, MAX_BEHIND).map(({ kr, score }) => ({
      id: kr.id,
      label: kr.label,
      value: formatKrValue(kr, { yes: "", no: "" }),
      score,
    })),
    behindCount: behind.length,
  };
}

function tasksBlock({ weekTasks }: GoalsData, personId: string): HomeSummary["tasks"] {
  const own = weekTasks.filter((task) => task.assigneeId === personId);
  const open = own.filter((task) => task.status !== "done");
  return {
    open: open.slice(0, MAX_TASKS).map(({ id, title }) => ({ id, title })),
    openCount: open.length,
    total: own.length,
  };
}

/** Everything Home shows, from the sections the person may see. */
export function homeSummary(s: HomeSources): HomeSummary {
  const alerts = [...orderAlerts(s), ...financeAlerts(s), ...unpaidAlert(s), ...accessAlert(s)].toSorted(
    (a, b) =>
      Number(b.tone === "red") - Number(a.tone === "red") ||
      alertOrder.indexOf(a.kind) - alertOrder.indexOf(b.kind),
  );
  return {
    today: s.today,
    alerts,
    jobs: s.jobs && jobsBlock(s.jobs, s.today),
    money: s.finance && moneyBlock(s.finance),
    sales: s.orders && salesBlock(s.orders),
    sprint: s.goals && sprintBlock(s.goals),
    tasks: s.goals && tasksBlock(s.goals, s.personId),
  };
}

/** The demo's person of a role; the seed has no manager, whose tasks are then none. */
export function demoPersonOf(people: readonly Person[], role: Person["role"]): string {
  return people.find((p) => p.role === role)?.id ?? "";
}
