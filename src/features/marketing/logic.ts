import type { ChannelId, ChannelWeek } from "@/demo/marketing";
import type { CityId } from "@/demo/types";

export type CityFilter = CityId | "all";

export interface ChannelRow {
  channel: ChannelId;
  spendCents: number | null;
  leads: number;
  quotes: number;
  orders: number;
  revenueCents: number;
}

export interface ChannelTotals extends Omit<ChannelRow, "channel" | "spendCents"> {
  spendCents: number;
  /** spend ÷ orders; null without orders. */
  cacCents: number | null;
  /** revenue ÷ spend, one decimal; null without spend. */
  roas: number | null;
  /** revenue ÷ orders; null without orders. */
  avgTicketCents: number | null;
}

const sumNullable = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/** One row per channel for the selected city (both cities summed for "all"), in source order. */
export function channelRows(weeks: readonly ChannelWeek[], city: CityFilter): ChannelRow[] {
  const rows = new Map<ChannelId, ChannelRow>();
  for (const w of weeks) {
    if (city !== "all" && w.cityId !== city) continue;
    const prev = rows.get(w.channel);
    rows.set(
      w.channel,
      prev
        ? {
            channel: w.channel,
            spendCents: sumNullable(prev.spendCents, w.spendCents),
            leads: prev.leads + w.leads,
            quotes: prev.quotes + w.quotes,
            orders: prev.orders + w.orders,
            revenueCents: prev.revenueCents + w.revenueCents,
          }
        : { ...w },
    );
  }
  return [...rows.values()];
}

export function cac(spendCents: number | null, orders: number): number | null {
  return spendCents && orders > 0 ? Math.round(spendCents / orders) : null;
}

/** Rounded to one decimal, half up (R$ 2.535 ÷ R$ 300 → 8.5). */
export function roas(revenueCents: number, spendCents: number | null): number | null {
  return spendCents ? Math.round((revenueCents * 10) / spendCents) / 10 : null;
}

export function totals(rows: readonly ChannelRow[]): ChannelTotals {
  const t = rows.reduce(
    (acc, r) => ({
      spendCents: acc.spendCents + (r.spendCents ?? 0),
      leads: acc.leads + r.leads,
      quotes: acc.quotes + r.quotes,
      orders: acc.orders + r.orders,
      revenueCents: acc.revenueCents + r.revenueCents,
    }),
    { spendCents: 0, leads: 0, quotes: 0, orders: 0, revenueCents: 0 },
  );
  return {
    ...t,
    cacCents: cac(t.spendCents, t.orders),
    roas: roas(t.revenueCents, t.spendCents),
    avgTicketCents: t.orders > 0 ? Math.round(t.revenueCents / t.orders) : null,
  };
}

/** Percentage rounded to one decimal, e.g. 17 / 212 → 8.0. */
export function percent1(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
}
