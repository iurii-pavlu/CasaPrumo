/**
 * Ad spend per campaign and day (C-04): the form's rules, the rules of a row
 * from a CSV, and the freshness line. Pure, shared by the screen and the
 * server, which checks everything again (docs/BACKEND.md §1).
 *
 * Spend is a marketing figure, never a ledger row: the card charge of Meta or
 * Google is the ledger expense (category «ads»), so the P&L counts it once.
 */
import { isCalendarDay, parseOpeningCashAmount } from "@/features/finance/opening-cash";
import { campaignChannels, type CampaignChannel, type CampaignRow } from "./campaign-logic";

/** More than R$ 100 000 on one campaign in one day is a typing mistake for this business. */
export const MAX_SPEND_DAY_CENTS = 10_000_000;
export const MAX_SPEND_COUNT = 1_000_000_000;
export const EARLIEST_SPEND_DAY = "2020-01-01";
/** Campaign-days one import may save: ten campaigns over three months. */
export const MAX_IMPORT_DAYS = 1000;

/** The platforms whose CSV the panel reads. */
export const csvChannels = ["meta", "google_ads"] as const satisfies readonly CampaignChannel[];
export type CsvChannel = (typeof csvChannels)[number];

/**
 * How many days each automatic read takes again, because the platform still
 * corrects them. Meta: no figure changes after 28 days (Insights «Limits &
 * Best Practices»). Google takes invalid clicks out of the cost until the
 * month's invoice (Google Ads Help «About invalid traffic»): a month and some days.
 */
export const SPEND_REREAD_DAYS: Record<CsvChannel, number> = { meta: 28, google_ads: 35 };

/** `api`: read from the platform by the jobs of C-20 (Meta Ads) and C-23 (Google Ads). */
export type SpendSource = "manual" | "csv" | "api";

/** Why the last read of a platform failed; the screen has a sentence for each. */
export const adSyncErrorCodes = [
  "CONFIG_INVALID",
  "ACCESS_DENIED",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "REQUEST_REFUSED",
  "RESPONSE_INVALID",
  "CURRENCY",
  "TIME_ZONE",
  "VERSION_RETIRED",
  "INTERNAL",
] as const;
export type AdSyncErrorCode = (typeof adSyncErrorCodes)[number];

/** How the automatic read of a platform stands (C-20); a platform never read has none. */
export interface AdSyncStatus {
  channel: CsvChannel;
  /** The last whole read and the last day it covered; null before the first one. */
  last: { readAt: string; through: string } | null;
  /** The last whole read is older than 26 hours (docs/BACKEND.md §20.3). */
  stale: boolean;
  /** Campaign-days the last read left as they were: unreadable, or of a campaign gone from the platform. */
  leftOut: number;
  gone: number;
  /** What the account spent and the panel does not hold, and the other way round; null when they agree. */
  missing: { spendCents: number; days: number } | null;
  extra: { spendCents: number; days: number } | null;
  /** The reads fail since then; null once one went well. */
  error: { code: AdSyncErrorCode; at: string } | null;
  /** Platform campaigns that spent and carry no code of the panel: their spend is in no figure. */
  unlinked: { name: string; spendCents: number }[];
}

/** What a day holds; null = not known. */
export interface SpendFigures {
  spendCents: number;
  impressions: number | null;
  clicks: number | null;
  conversations: number | null;
}

/** One campaign's day to save. */
export interface SpendEntry extends SpendFigures {
  campaignId: string;
  date: string;
}

/** One campaign's day as saved. */
export interface SpendDay extends SpendEntry {
  source: SpendSource;
  /** Goes up with every change; a save names the one it saw. */
  version: number;
}

/** The latest day a campaign has, and when and how spend was last entered. */
export interface SpendFreshness {
  date: string;
  /** ISO instant of the last save. */
  savedAt: string;
  source: SpendSource;
}

export const spendKey = (day: Pick<SpendEntry, "campaignId" | "date">) => `${day.campaignId} ${day.date}`;

/** Does a save change nothing? Views, clicks and conversations count too. */
export const sameFigures = (a: SpendFigures, b: SpendFigures) =>
  a.spendCents === b.spendCents &&
  a.impressions === b.impressions &&
  a.clicks === b.clicks &&
  a.conversations === b.conversations;

/** The «Внести расход» form as typed. */
export interface SpendForm {
  campaignId: string;
  date: string;
  spend: string;
  impressions: string;
  clicks: string;
  conversations: string;
}

export type SpendFormErrors = Partial<
  Record<keyof SpendForm, "required" | "invalid" | "range" | "future" | "count">
>;

const countFields = ["impressions", "clicks", "conversations"] as const;

/** "1.250" or "1 250" → 1250; "" → null; undefined when it is not a whole number. */
function parseCountField(typed: string): number | null | undefined {
  const text = typed.replace(/[\s.]/g, "");
  if (typed.trim() === "") return null;
  if (!/^\d{1,10}$/.test(text)) return undefined;
  const value = Number(text);
  return value <= MAX_SPEND_COUNT ? value : undefined;
}

const dateError = (date: string, today: string) =>
  !isCalendarDay(date) || date < EARLIEST_SPEND_DAY ? "invalid" : date > today ? "future" : null;

/** Checks the form against `today` (São Paulo). Zero is a day without spend. */
export function parseSpendForm(
  form: SpendForm,
  today: string,
): { ok: true; value: SpendEntry } | { ok: false; errors: SpendFormErrors } {
  const errors: SpendFormErrors = {};
  if (!form.campaignId) errors.campaignId = "required";
  const date = form.date.trim();
  const wrongDate = dateError(date, today);
  if (wrongDate) errors.date = wrongDate;
  const spendCents = parseOpeningCashAmount(form.spend);
  if (form.spend.trim() === "") errors.spend = "required";
  else if (spendCents === null || spendCents < 0) errors.spend = "invalid";
  else if (spendCents > MAX_SPEND_DAY_CENTS) errors.spend = "range";
  const counts = { impressions: null, clicks: null, conversations: null } as Record<
    (typeof countFields)[number],
    number | null
  >;
  for (const field of countFields) {
    const value = parseCountField(form[field]);
    if (value === undefined) errors[field] = "count";
    else counts[field] = value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { campaignId: form.campaignId, date, spendCents: spendCents!, ...counts } };
}

const isCount = (value: number | null) =>
  value === null || (Number.isSafeInteger(value) && value >= 0 && value <= MAX_SPEND_COUNT);

/** The rules of the form for a row that arrives as numbers (an import). */
export const isSpendEntry = (entry: SpendEntry, today: string): boolean =>
  dateError(entry.date, today) === null &&
  Number.isSafeInteger(entry.spendCents) &&
  entry.spendCents >= 0 &&
  entry.spendCents <= MAX_SPEND_DAY_CENTS &&
  countFields.every((field) => isCount(entry[field]));

/** What an import would do to the days already saved. */
export interface ImportPlan {
  added: SpendEntry[];
  /** Days whose figures change, with what is saved now. */
  changed: { before: SpendDay; after: SpendEntry }[];
  unchanged: number;
}

export function planImport(entries: readonly SpendEntry[], saved: readonly SpendDay[]): ImportPlan {
  const byKey = new Map(saved.map((d) => [spendKey(d), d]));
  const plan: ImportPlan = { added: [], changed: [], unchanged: 0 };
  for (const entry of entries) {
    const before = byKey.get(spendKey(entry));
    if (!before) plan.added.push(entry);
    else if (sameFigures(before, entry)) plan.unchanged += 1;
    else plan.changed.push({ before, after: entry });
  }
  return plan;
}

/**
 * The freshness of each channel that has spend: its latest day, and when and
 * how something was last entered (docs/BACKEND.md §20.3).
 */
export function spendFreshness(
  rows: readonly Pick<CampaignRow, "channel" | "lastSpend">[],
): { channel: CampaignChannel; last: SpendFreshness }[] {
  return campaignChannels.flatMap((channel) => {
    const all = rows.flatMap((r) => (r.channel === channel && r.lastSpend ? [r.lastSpend] : []));
    if (all.length === 0) return [];
    const newest = all.reduce((a, b) => (b.savedAt > a.savedAt ? b : a));
    const date = all.reduce((latest, d) => (d.date > latest ? d.date : latest), all[0]!.date);
    return [{ channel, last: { ...newest, date } }];
  });
}

/** Whole centavos per lead; null without spend entered or without leads. */
export const costPerLead = (spendCents: number | null, leads: number): number | null =>
  spendCents !== null && leads > 0 ? Math.round(spendCents / leads) : null;

/** The demo keeps saves on the page: the days and the campaigns' totals after them. */
export function applySpend(
  rows: readonly CampaignRow[],
  days: readonly SpendDay[],
  entries: readonly SpendEntry[],
  source: SpendSource,
  now: Date,
): { rows: CampaignRow[]; days: SpendDay[] } {
  const byKey = new Map(days.map((d) => [spendKey(d), d]));
  const change = new Map<string, number>();
  for (const entry of entries) {
    const before = byKey.get(spendKey(entry));
    if (before && sameFigures(before, entry)) continue;
    byKey.set(spendKey(entry), { ...entry, source, version: (before?.version ?? 0) + 1 });
    change.set(
      entry.campaignId,
      (change.get(entry.campaignId) ?? 0) + entry.spendCents - (before?.spendCents ?? 0),
    );
  }
  const all = [...byKey.values()].sort((a, b) => b.date.localeCompare(a.date));
  return {
    days: all,
    rows: rows.map((r) => {
      const added = change.get(r.id);
      if (added === undefined) return r;
      const date = all.find((d) => d.campaignId === r.id)!.date;
      return {
        ...r,
        spendCents: (r.spendCents ?? 0) + added,
        lastSpend: { date, savedAt: now.toISOString(), source },
      };
    }),
  };
}
