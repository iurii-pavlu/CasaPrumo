import type { Funnel, Role } from "@/demo/types";
import type { CacFigure, MetricsData } from "./data";

/** Below this many in the denominator a share is grey with "few data" (BACKEND §20.1, `min_n`). */
export const MIN_N = 10;

export const funnelSteps = ["dialogs", "leads", "quotes", "agreed", "paid", "reviews"] as const;
export type FunnelStep = (typeof funnelSteps)[number];

/** Each step's share of the step it is measured against (mockup: agreed is measured against leads). */
const base: Record<FunnelStep, FunnelStep | null> = {
  dialogs: null,
  leads: "dialogs",
  quotes: "leads",
  agreed: "leads",
  paid: "agreed",
  reviews: "paid",
};

export function funnelRows(f: Funnel) {
  return funnelSteps.map((step) => {
    const from = base[step];
    const percent = from && f[from] > 0 ? Math.round((f[step] / f[from]) * 100) : null;
    // A share of fewer than MIN_N cases is grey (BACKEND §20.1).
    const few = from !== null && f[from] < MIN_N;
    return { step, value: f[step], from, percent, few, share: f.dialogs > 0 ? f[step] / f.dialogs : 0 };
  });
}

/** The consecutive pair that loses the most people, e.g. 31 dialogs → 14 leads loses 17. */
export function biggestLoss(f: Funnel): { from: FunnelStep; to: FunnelStep; lost: number; of: number } {
  let best = { from: funnelSteps[0] as FunnelStep, to: funnelSteps[1] as FunnelStep, lost: -1, of: 0 };
  for (let i = 1; i < funnelSteps.length; i++) {
    const from = funnelSteps[i - 1];
    const to = funnelSteps[i];
    const lost = f[from] - f[to];
    if (lost > best.lost) best = { from, to, lost, of: f[from] };
  }
  return best;
}

/** Rounded percent, or null without a base. */
export function pct(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 100) : null;
}

/**
 * Ad spend ÷ orders paid, whole centavos (C-07). Null when no spend was entered
 * or nobody paid; spend entered as zero is a CAC of R$ 0.
 */
export function cacCents({ spendCents, paid }: Pick<CacFigure, "spendCents" | "paid">): number | null {
  return spendCents !== null && paid > 0 ? Math.round(spendCents / paid) : null;
}

/** How many times one order's margin covers a customer's cost, from the exact CAC; null when it is unknown or zero. */
export function marginToCac(
  marginCents: number,
  { spendCents, paid }: Pick<CacFigure, "spendCents" | "paid">,
): number | null {
  return spendCents && paid > 0 ? (marginCents * paid) / spendCents : null;
}

/**
 * The last day with spend entered when it is older than yesterday: the orders
 * after it have no spend against them, so the CAC looks lower than it is.
 */
export function lateSpendDay(spendThrough: string | null | undefined, today: string): string | null {
  if (!spendThrough) return null;
  return Date.parse(today) - Date.parse(spendThrough) > 86_400_000 ? spendThrough : null;
}

/**
 * What a role sees of the margin: only the owner has it and its definitions
 * (BACKEND §4.5). With the database the server has already left them out; the
 * demo set is one for every role, so the screen does the same for its manager.
 */
export function asSeenBy(role: Role, data: MetricsData): MetricsData {
  if (role === "owner") return data;
  return {
    ...data,
    definitions: data.definitions.filter((d) => !d.ownerOnly),
    unitEconomics: { ...data.unitEconomics, margin: "hidden" },
  };
}

/** Below this many leads a channel's share is shown as counts only (mockup: "0 из 2", "1 из 1"). */
export const MIN_N_CHANNEL = 3;

/** Maps a value to the chart's y pixel, given the visible range. */
export function scaleY(value: number, min: number, max: number, height: number): number {
  return height - ((value - min) / (max - min)) * height;
}
