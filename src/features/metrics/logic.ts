import type { Funnel } from "@/demo/types";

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
    return { step, value: f[step], from, percent, share: f.dialogs > 0 ? f[step] / f.dialogs : 0 };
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

/** Below this many in the denominator a share is grey with "few data" (BACKEND §20.1, `min_n`). */
export const MIN_N = 10;

/** Below this many leads a channel's share is shown as counts only (mockup: "0 из 2", "1 из 1"). */
export const MIN_N_CHANNEL = 3;

/** Maps a value to the chart's y pixel, given the visible range. */
export function scaleY(value: number, min: number, max: number, height: number): number {
  return height - ((value - min) / (max - min)) * height;
}

/** Order margin after installer, consumables, travel and tax. */
export function marginCents(u: {
  avgTicketCents: number;
  installerCents: number;
  consumablesCents: number;
  travelCents: number;
  taxCents: number;
}): number {
  return u.avgTicketCents - u.installerCents - u.consumablesCents - u.travelCents - u.taxCents;
}
