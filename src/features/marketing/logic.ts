import type { ChannelId } from "@/demo/marketing";
import type { CityId } from "@/demo/types";

export type CityFilter = CityId | "all";

/** Rows of «Каналы»: the mockup's five, and three the database also knows (C-12). */
export type MarketingChannel = ChannelId | "instagramBot" | "aiAssistants" | "other";

/** What a channel or a campaign cost and brought over a period. */
export interface Figures {
  /** Ad spend; null when none was entered, which is not R$ 0. */
  spendCents: number | null;
  leads: number;
  /** Quotes: with the database those sent in the period, in the demo the week's leads that got one. */
  quotes: number;
  /** Orders paid. */
  orders: number;
  revenueCents: number;
  /** The latest day with spend entered up to the period's end, also one before the period; ISO date. */
  spendThrough?: string | null;
}

export interface ChannelFigures extends Figures {
  channel: MarketingChannel;
  /** Null: a campaign of every city, or an event whose city is not known. */
  cityId: CityId | null;
}

export interface ChannelRow extends Figures {
  channel: MarketingChannel;
  /**
   * With one city chosen: spend of the campaigns of every city, which belongs to
   * no city. While there is any, the city's CAC and ROAS are not known.
   */
  sharedSpendCents: number;
}

export interface ChannelTotals extends Omit<ChannelRow, "channel" | "spendThrough"> {
  /** spend ÷ orders; null when it is not known. */
  cacCents: number | null;
  /** revenue ÷ spend, one decimal; null when it is not known. */
  roas: number | null;
  /** revenue ÷ orders; null without orders. */
  avgTicketCents: number | null;
}

const sumNullable = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

const latest = (a: string | null | undefined, b: string | null | undefined) =>
  !a ? (b ?? null) : !b || a > b ? a : b;

/** Two sets of figures added up; the latest day with spend of either. */
export function addFigures(a: Figures, b: Figures): Figures {
  return {
    spendCents: sumNullable(a.spendCents, b.spendCents),
    leads: a.leads + b.leads,
    quotes: a.quotes + b.quotes,
    orders: a.orders + b.orders,
    revenueCents: a.revenueCents + b.revenueCents,
    spendThrough: latest(a.spendThrough, b.spendThrough),
  };
}

export const noFigures: Figures = { spendCents: null, leads: 0, quotes: 0, orders: 0, revenueCents: 0 };

/** The order of the table; the first five are always shown, the others only when they hold something. */
const channelOrder: readonly MarketingChannel[] = [
  "meta",
  "googleAds",
  "googleMaps",
  "referrals",
  "partnersB2b",
  "instagramBot",
  "aiAssistants",
  "other",
];
const ALWAYS_SHOWN = 5;

const holdsSomething = (r: ChannelRow) =>
  r.spendCents !== null || r.sharedSpendCents > 0 || r.leads + r.quotes + r.orders > 0;

/** One row per channel for the selected city (all of them summed for "all"), in the table's order. */
export function channelRows(figures: readonly ChannelFigures[], city: CityFilter): ChannelRow[] {
  const rows = channelOrder.map((channel): ChannelRow => {
    const own = figures.filter((f) => f.channel === channel);
    const chosen = own.filter((f) => city === "all" || f.cityId === city);
    const shared = city === "all" ? [] : own.filter((f) => f.cityId === null);
    return {
      channel,
      ...chosen.reduce(addFigures, noFigures),
      sharedSpendCents: shared.reduce((sum, f) => sum + (f.spendCents ?? 0), 0),
    };
  });
  return rows.filter((r, i) => i < ALWAYS_SHOWN || holdsSomething(r));
}

/** Spend ÷ orders paid, whole centavos; R$ 0 when the spend was entered as zero (as Metrics, C-07). */
export function cac(spendCents: number | null, orders: number): number | null {
  return spendCents !== null && orders > 0 ? Math.round(spendCents / orders) : null;
}

/** Rounded to one decimal, half up (R$ 2.535 ÷ R$ 300 → 8.5). */
export function roas(revenueCents: number, spendCents: number | null): number | null {
  return spendCents ? Math.round((revenueCents * 10) / spendCents) / 10 : null;
}

/** CAC and ROAS of a row or a total; both unknown while some of the spend belongs to no city. */
export function ratiosOf(
  f: Pick<ChannelRow, "spendCents" | "orders" | "revenueCents" | "sharedSpendCents">,
): Pick<ChannelTotals, "cacCents" | "roas"> {
  if (f.sharedSpendCents > 0) return { cacCents: null, roas: null };
  return { cacCents: cac(f.spendCents, f.orders), roas: roas(f.revenueCents, f.spendCents) };
}

export function totals(rows: readonly ChannelRow[]): ChannelTotals {
  const sum = rows.reduce(addFigures, noFigures);
  const t = {
    spendCents: sum.spendCents,
    leads: sum.leads,
    quotes: sum.quotes,
    orders: sum.orders,
    revenueCents: sum.revenueCents,
    sharedSpendCents: rows.reduce((total, r) => total + r.sharedSpendCents, 0),
  };
  return {
    ...t,
    ...ratiosOf(t),
    avgTicketCents: t.orders > 0 ? Math.round(t.revenueCents / t.orders) : null,
  };
}

/**
 * Whole percent of leads that got a quote; null without leads, and when more
 * quotes were sent than leads came (quotes of earlier leads), where a share
 * would say nothing.
 */
export function quoteShare({ quotes, leads }: Pick<Figures, "quotes" | "leads">): number | null {
  return leads > 0 && quotes <= leads ? Math.round((quotes / leads) * 100) : null;
}

/**
 * The last day with spend entered when days of the period up to yesterday still
 * miss it: the orders of those days have no spend against them, so the CAC looks
 * lower than it is. Today is not over, so it is never missed.
 */
export function lateSpend(through: string | null | undefined, to: string, today: string): string | null {
  if (!through) return null;
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  return through < (to < yesterday ? to : yesterday) ? through : null;
}

/** Percentage rounded to one decimal, e.g. 17 / 212 → 8.0. */
export function percent1(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
}
