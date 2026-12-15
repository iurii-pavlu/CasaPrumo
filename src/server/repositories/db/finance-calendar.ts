/**
 * The Finance calendar from PostgreSQL (B-06c): today in São Paulo, the
 * summary periods, the opening cash and the tax rule.
 *
 * - Week: the last full Monday–Sunday week (as the Goals finance card); month:
 *   the 1st up to today; sprint: the current sprint's first day up to today
 *   (the month when there is no sprint).
 * - Opening cash: the setting `finance.opening_cash` ({ cents, on }); without
 *   it the balance starts at zero on the ledger's first day. A stored value
 *   that does not parse stops the page instead of showing a wrong balance.
 * - The tax rule has no table before Phase D (`tax_rules`): the MEI estimate of
 *   the demo set, to confirm with the accountant.
 */
import { z } from "zod";
import { taxRule } from "@/demo/finance";
import type { FinanceCalendar } from "@/features/finance/data";
import type { DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";
import { currentSprint } from "./goals";
import { lastFullWeek } from "./goals-overview";
import { localDate, localInstant } from "./shared";

export const OPENING_CASH_KEY = "finance.opening_cash";

export const openingCashValue = z
  .object({
    cents: z.number().int().safe(),
    on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();

export async function loadFinanceCalendar(
  db: DbExecutor,
  now: Date,
  firstLedgerDay: string | undefined,
): Promise<FinanceCalendar> {
  const today = localDate(now);
  const month = { from: `${today.slice(0, 8)}01`, to: today };
  const { sprint } = await currentSprint(db, now);
  const stored = await settingAt(db, OPENING_CASH_KEY, now);
  let openingCash: FinanceCalendar["openingCash"] = { cents: 0, on: firstLedgerDay ?? today };
  if (stored !== undefined) {
    const parsed = openingCashValue.safeParse(stored);
    if (!parsed.success) throw new Error(`Setting "${OPENING_CASH_KEY}" is not valid`);
    openingCash = parsed.data;
  }
  return {
    now: localInstant(now),
    today,
    periods: {
      week: lastFullWeek(today),
      month,
      sprint: sprint && sprint.startsOn <= today ? { from: sprint.startsOn, to: today } : month,
    },
    openingCash,
    taxRule,
  };
}
