/**
 * What a platform's report does to the saved days (C-20). Pure: the rules of
 * `ad-sync.ts`, tested without a database.
 */
import { campaignsNamed, entriesOf } from "@/features/marketing/ad-csv";
import {
  isSpendEntry,
  sameFigures,
  spendKey,
  type CsvChannel,
  type SpendDay,
  type SpendEntry,
} from "@/features/marketing/ad-spend";
import type { CampaignRef } from "@/features/marketing/campaign-logic";
import type { AdsDay, AdsRange, AdsReport } from "@/server/ads/types";

/** After a long pause a read goes back to the last day covered, at most this far. */
export const SYNC_MAX_DAYS = 90;

export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Up to yesterday (today is not over), the platform's `SPEND_REREAD_DAYS`, longer after a pause. */
export function syncRange(today: string, coveredThrough: string | null, rereadDays: number): AdsRange {
  const to = addDays(today, -1);
  const usual = addDays(to, 1 - rereadDays);
  const next = coveredThrough === null ? usual : addDays(coveredThrough, 1);
  const from = next < usual ? next : usual;
  const furthest = addDays(to, 1 - SYNC_MAX_DAYS);
  return { from: from < furthest ? furthest : from, to };
}

/** A platform campaign as the last reads left it. */
export interface KnownLink {
  externalId: string;
  campaignId: string | null;
  lastSpendDay: string | null;
}

export interface Link {
  externalId: string;
  name: string;
  campaignId: string | null;
  /** The panel campaign it was linked to before this read. */
  was: string | null;
  recentSpendCents: number;
  lastSpendDay: string | null;
}

/**
 * Whose spend each reported campaign is. One code of the panel in the name
 * decides, also against an earlier link; with none, or several, the earlier
 * link stays. A name alone is not enough: nobody checks a read before it is
 * saved, unlike a CSV.
 */
export function linkCampaigns(
  report: AdsReport,
  known: readonly KnownLink[],
  campaigns: readonly (CampaignRef & { id: string })[],
  channel: CsvChannel,
): Link[] {
  const before = new Map(known.map((k) => [k.externalId, k.campaignId]));
  const links = new Map<string, Link & { nameDay: string }>();
  const see = (row: { externalId: string; name: string; date: string }, spendCents: number) => {
    const link = links.get(row.externalId) ?? {
      externalId: row.externalId,
      name: row.name,
      nameDay: row.date,
      campaignId: null,
      was: before.get(row.externalId) ?? null,
      recentSpendCents: 0,
      lastSpendDay: null,
    };
    if (row.date > link.nameDay) Object.assign(link, { name: row.name, nameDay: row.date });
    link.recentSpendCents += spendCents;
    if (spendCents > 0 && (link.lastSpendDay === null || row.date > link.lastSpendDay))
      link.lastSpendDay = row.date;
    links.set(row.externalId, link);
  };
  for (const day of report.days) see(day, day.spendCents);
  for (const day of report.unreadable) see(day, 0);
  return [...links.values()].map(({ externalId, name, was, recentSpendCents, lastSpendDay }) => {
    const named = campaignsNamed(name, campaigns, channel);
    const campaignId = named.length === 1 ? named[0]!.id : was;
    return { externalId, name, campaignId, was, recentSpendCents, lastSpendDay };
  });
}

type DayKey = Pick<SpendEntry, "campaignId" | "date">;

/** Days on which the panel and the ad account disagree, and by how much in all. */
export interface Difference {
  cents: number;
  dates: string[];
}

export interface SyncPlan {
  links: Link[];
  /** Days to write: other figures, or the same ones that were typed or came from a CSV until now. */
  changed: SpendEntry[];
  /** Days left as they are, because the platform's figures for them cannot be used. */
  leftOut: DayKey[];
  /** Days left as they are, because a campaign that spent on them is no longer in the report. */
  gone: DayKey[];
  /** The account spent more than the panel holds after this read (campaigns without a code aside). */
  missing: Difference;
  /** The panel holds more than the account spent. */
  extra: Difference;
}

/** What one read has to go by. */
export interface SyncInput {
  report: AdsReport;
  known: readonly KnownLink[];
  campaigns: readonly (CampaignRef & { id: string })[];
  channel: CsvChannel;
  /** Every saved day of these campaigns in the range. */
  saved: readonly SpendDay[];
  range: AdsRange;
  today: string;
}

/**
 * The days to write. Platform campaigns with one code are added up. A day is
 * left as it is when any part of its sum is unreadable, when it breaks the
 * rules of spend (more than R$ 100 000), or when a linked campaign that spent
 * on it before is missing from the report: a sum without it would be too low.
 * A saved day the platform is silent about stays.
 *
 * Another code in the name moves the campaign's money: every day it reports
 * leaves the old campaign, however it was entered there, as it is written to
 * the new one, so no day counts twice. A number typed for that day which the
 * platform does not give goes along (`moveDays`). A move that cannot be done
 * for all of its days waits: until then the campaign stays where it was, whole.
 */
export function planSync(input: SyncInput): SyncPlan {
  const { report, known, campaigns, channel, saved, range } = input;
  const links = linkCampaigns(report, known, campaigns, channel);
  for (;;) {
    const days = daysFor(links, input);
    const waiting = links.filter(
      (l) =>
        isMoved(l) &&
        [...report.days, ...report.unreadable].some(
          ({ externalId, date }) =>
            externalId === l.externalId &&
            [l.was!, l.campaignId!].some((campaignId) => {
              const key = spendKey({ campaignId, date });
              return days.leftOut.has(key) || days.gone.has(key);
            }),
        ),
    );
    if (waiting.length === 0) {
      const { changed } = days;
      return {
        links,
        changed,
        leftOut: dayKeys(days.leftOut),
        gone: dayKeys(days.gone),
        ...compareWithAccount(report, links, saved, changed, range),
      };
    }
    // Each round takes at least one move back, so this ends.
    for (const link of waiting) link.campaignId = link.was;
  }
}

const isMoved = (l: Link) => l.was !== null && l.was !== l.campaignId;

const dayKeys = (keys: ReadonlySet<string>): DayKey[] =>
  [...keys].sort().map((key) => {
    const [campaignId, date] = key.split(" ") as [string, string];
    return { campaignId, date };
  });

function daysFor(links: readonly Link[], { report, known, saved, range, today }: SyncInput) {
  const target = new Map(links.map((l) => [l.externalId, l.campaignId]));
  const entries = entriesOf(
    report.days.map((d) => ({ ...d, name: d.externalId })),
    target,
  );
  const leftOut = new Set<string>();
  for (const { externalId, date } of report.unreadable) {
    const campaignId = target.get(externalId);
    if (campaignId) leftOut.add(spendKey({ campaignId, date }));
  }
  for (const entry of entries) if (!isSpendEntry(entry, today)) leftOut.add(spendKey(entry));

  const gone = new Set<string>();
  for (const { externalId, campaignId, lastSpendDay } of known) {
    if (!campaignId || lastSpendDay === null || lastSpendDay < range.from || target.has(externalId)) continue;
    for (const day of [...entries, ...saved.filter((d) => d.source === "api")])
      if (day.campaignId === campaignId && day.date >= range.from && day.date <= lastSpendDay)
        gone.add(spendKey(day));
  }

  const before = new Map(saved.map((d) => [spendKey(d), d]));
  const byKey = new Map(entries.map((e) => [spendKey(e), e]));
  const was = new Map(links.filter(isMoved).map((l) => [l.externalId, l.was!]));
  const movedDays = new Map<string, AdsDay[]>();
  for (const day of report.days) {
    const campaignId = was.get(day.externalId);
    if (!campaignId) continue;
    const key = spendKey({ campaignId, date: day.date });
    // Nothing else of the old campaign on that day: what it holds is the money that moved.
    if (before.has(key) && !byKey.has(key)) movedDays.set(key, [...(movedDays.get(key) ?? []), day]);
  }
  const { emptied, carried } = moveDays(movedDays, target, before, byKey);

  const changed = [...byKey, ...emptied].flatMap(([key, entry]) => {
    if (leftOut.has(key) || gone.has(key)) return [];
    const old = before.get(key);
    // A count the platform did not give does not wipe one that is known, except where it moved away.
    const known = (count: SpendCount) =>
      entry[count] ?? (emptied.has(key) ? null : (old?.[count] ?? carried.get(key)?.[count] ?? null));
    const next: SpendEntry = {
      ...entry,
      impressions: known("impressions"),
      clicks: known("clicks"),
      conversations: known("conversations"),
    };
    return old?.source === "api" && sameFigures(old, next) ? [] : [next];
  });
  return { changed, leftOut, gone };
}

const spendCounts = ["impressions", "clicks", "conversations"] as const;
type SpendCount = (typeof spendCounts)[number];

/**
 * What stays at the old campaign on the days that left it whole, and what they
 * take along. Spend and the counts the platform gives are zero there now, as
 * it gives them for the new campaign. A count it does not give (Google Ads:
 * conversations) was typed or came from a CSV: it goes along and leaves «not
 * known» behind. It stays where it was when the day went to two campaigns, or
 * when the new one has a number of its own: nobody could say whose it is.
 */
function moveDays(
  movedDays: ReadonlyMap<string, readonly AdsDay[]>,
  target: ReadonlyMap<string, string | null>,
  before: ReadonlyMap<string, SpendDay>,
  byKey: ReadonlyMap<string, SpendEntry>,
) {
  const emptied = new Map<string, SpendEntry>();
  const carried = new Map<string, Partial<Record<SpendCount, number>>>();
  for (const [key, days] of movedDays) {
    const { campaignId, date, ...old } = before.get(key)!;
    const left: SpendEntry = {
      campaignId,
      date,
      spendCents: 0,
      impressions: 0,
      clicks: 0,
      conversations: 0,
    };
    const goals = new Set(days.map((d) => spendKey({ campaignId: target.get(d.externalId)!, date })));
    const goal = goals.size === 1 ? [...goals][0]! : null;
    for (const count of spendCounts) {
      if (days.some((d) => d[count] !== null)) continue;
      const free = goal !== null && (byKey.get(goal)?.[count] ?? before.get(goal)?.[count] ?? null) === null;
      left[count] = free ? null : old[count];
      const number = old[count];
      if (free && number !== null) {
        const along = carried.get(goal) ?? {};
        carried.set(goal, { ...along, [count]: (along[count] ?? 0) + number });
      }
    }
    emptied.set(key, left);
  }
  return { emptied, carried };
}

/**
 * The panel after the read against the account's own total of each day, which
 * counts deleted campaigns too. A centavo a campaign may be rounding.
 */
function compareWithAccount(
  report: AdsReport,
  links: readonly Link[],
  saved: readonly SpendDay[],
  changed: readonly SpendEntry[],
  range: AdsRange,
): { missing: Difference; extra: Difference } {
  const after = new Map([...saved, ...changed].map((d) => [spendKey(d), d]));
  const unlinked = new Set(links.flatMap((l) => (l.campaignId === null ? [l.externalId] : [])));
  const total = new Map(report.totals.map((t) => [t.date, t.spendCents]));
  const missing: Difference = { cents: 0, dates: [] };
  const extra: Difference = { cents: 0, dates: [] };
  for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
    const rows = report.days.filter((d) => d.date === date);
    const held =
      [...after.values()].reduce((sum, d) => (d.date === date ? sum + d.spendCents : sum), 0) +
      rows.reduce((sum, d) => (unlinked.has(d.externalId) ? sum + d.spendCents : sum), 0);
    const difference = (total.get(date) ?? 0) - held;
    if (Math.abs(difference) <= rows.length) continue;
    const side = difference > 0 ? missing : extra;
    side.cents += Math.abs(difference);
    side.dates.push(date);
  }
  return { missing, extra };
}
