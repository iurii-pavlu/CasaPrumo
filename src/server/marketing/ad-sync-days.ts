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
import type { AdsRange, AdsReport } from "@/server/ads/types";

/** Meta does not change a figure after 28 days (Insights «Limits & Best Practices»), so each read takes them again. */
export const SYNC_DAYS = 28;
/** After a long pause a read goes back to the last day covered, at most this far. */
export const SYNC_MAX_DAYS = 90;

export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Up to yesterday (today is not over), 28 days, longer after a pause. */
export function syncRange(today: string, coveredThrough: string | null): AdsRange {
  const to = addDays(today, -1);
  const usual = addDays(to, 1 - SYNC_DAYS);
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

export interface SyncPlan {
  /** Days that differ from what is saved. */
  changed: SpendEntry[];
  /** Days left as they are, because the platform's figures for them cannot be used. */
  leftOut: Pick<SpendEntry, "campaignId" | "date">[];
}

/**
 * The days to write. Platform campaigns with one code are added up. A day is
 * left as it is when any part of its sum is unreadable, when it breaks the
 * rules of spend (more than R$ 100 000), or when a linked campaign that spent
 * on it before is missing from the report: a sum without it would be too low.
 *
 * A saved day the platform is silent about stays, with one exception: a day
 * the panel itself read is set to zero when its platform campaign now carries
 * another campaign's code, or the same money would count twice.
 */
export function planSync(
  report: AdsReport,
  links: readonly Link[],
  known: readonly KnownLink[],
  saved: readonly SpendDay[],
  range: AdsRange,
  today: string,
): SyncPlan {
  const target = new Map(links.map((l) => [l.externalId, l.campaignId]));
  const entries = entriesOf(
    report.days.map((d) => ({ ...d, name: d.externalId })),
    target,
  );
  const blocked = new Set<string>();
  for (const { externalId, date } of report.unreadable) {
    const campaignId = target.get(externalId);
    if (campaignId) blocked.add(spendKey({ campaignId, date }));
  }
  for (const entry of entries) if (!isSpendEntry(entry, today)) blocked.add(spendKey(entry));
  const byKey = new Map(entries.map((e) => [spendKey(e), e]));
  for (const { externalId, campaignId, lastSpendDay } of known) {
    if (!campaignId || lastSpendDay === null || lastSpendDay < range.from || target.has(externalId)) continue;
    for (const day of [...entries, ...saved.filter((d) => d.source === "api")])
      if (day.campaignId === campaignId && day.date >= range.from && day.date <= lastSpendDay)
        blocked.add(spendKey(day));
  }

  const left = new Set(links.flatMap((l) => (l.was && l.was !== l.campaignId ? [l.was] : [])));
  for (const day of saved)
    if (
      left.has(day.campaignId) &&
      day.source === "api" &&
      day.date >= range.from &&
      day.date <= range.to &&
      !byKey.has(spendKey(day))
    )
      byKey.set(spendKey(day), {
        campaignId: day.campaignId,
        date: day.date,
        spendCents: 0,
        impressions: 0,
        clicks: 0,
        conversations: 0,
      });

  const before = new Map(saved.map((d) => [spendKey(d), d]));
  const changed = [...byKey.values()].flatMap((entry) => {
    if (blocked.has(spendKey(entry))) return [];
    const old = before.get(spendKey(entry));
    // A count the platform did not give does not wipe one that is known.
    const next: SpendEntry = {
      ...entry,
      impressions: entry.impressions ?? old?.impressions ?? null,
      clicks: entry.clicks ?? old?.clicks ?? null,
      conversations: entry.conversations ?? old?.conversations ?? null,
    };
    return old && sameFigures(old, next) ? [] : [next];
  });
  const leftOut = [...blocked].sort().map((key) => {
    const [campaignId, date] = key.split(" ") as [string, string];
    return { campaignId, date };
  });
  return { changed, leftOut };
}
