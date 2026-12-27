import { campaigns, marketingPeriod } from "./marketing";

/** One day of a demo campaign's spend (C-04), by campaign code. */
export interface DemoSpendDay {
  code: string;
  date: string;
  spendCents: number;
  impressions: number;
  clicks: number;
}

const WEEK = 7;

const dayOfWeek = (n: number) =>
  new Date(Date.parse(`${marketingPeriod.from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The shown week of every demo campaign, day by day: the week's spend of
 * `campaigns` in seven equal parts, the odd centavos on the last day, so the
 * days add up to the numbers of Marketing. Views and clicks are invented.
 */
export const adSpendDays: readonly DemoSpendDay[] = campaigns.flatMap((c) =>
  Array.from({ length: WEEK }, (_, n) => {
    const part = Math.floor(c.spendCents / WEEK);
    const spendCents = n === WEEK - 1 ? c.spendCents - part * (WEEK - 1) : part;
    const impressions = Math.floor(spendCents / 2);
    return {
      code: c.code,
      date: dayOfWeek(n),
      spendCents,
      impressions,
      clicks: Math.floor(impressions / 60),
    };
  }),
);
