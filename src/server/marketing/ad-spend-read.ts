/** Reads of ad spend (C-04): campaign totals, the latest days, the remembered CSV columns, and the automatic read (C-20). */
import { and, desc, eq, gt, gte, inArray, isNull, lte, sql, sum } from "drizzle-orm";
import * as schema from "@/db/schema";
import { parseCsvColumns, type CsvColumns } from "@/features/marketing/ad-csv";
import {
  adSyncErrorCodes,
  csvChannels,
  spendKey,
  type AdSyncStatus,
  type CsvChannel,
  type SpendDay,
  type SpendEntry,
  type SpendFigures,
  type SpendFreshness,
  type SpendSource,
} from "@/features/marketing/ad-spend";
import type { DbExecutor } from "@/server/audit/types";

const columns = {
  campaignId: schema.adSpendDaily.campaignId,
  date: schema.adSpendDaily.date,
  spendCents: schema.adSpendDaily.spendCents,
  impressions: schema.adSpendDaily.impressions,
  clicks: schema.adSpendDaily.clicks,
  conversations: schema.adSpendDaily.conversations,
  source: schema.adSpendDaily.source,
  version: schema.adSpendDaily.version,
};

export const figuresOf = ({
  spendCents,
  impressions,
  clicks,
  conversations,
}: SpendFigures): SpendFigures => ({
  spendCents,
  impressions,
  clicks,
  conversations,
});

/** The saved rows of these campaign-days. */
export async function loadSavedDays(
  db: DbExecutor,
  keys: readonly Pick<SpendEntry, "campaignId" | "date">[],
): Promise<SpendDay[]> {
  if (keys.length === 0) return [];
  const wanted = new Set(keys.map(spendKey));
  const dates = keys.map((k) => k.date).sort();
  const rows = await db
    .select(columns)
    .from(schema.adSpendDaily)
    .where(
      and(
        inArray(schema.adSpendDaily.campaignId, [...new Set(keys.map((k) => k.campaignId))]),
        gte(schema.adSpendDaily.date, dates[0]!),
        lte(schema.adSpendDaily.date, dates.at(-1)!),
      ),
    );
  return rows.filter((r) => wanted.has(spendKey(r)));
}

/** Every saved day of these campaigns in the range (C-20). */
export async function loadCampaignDays(
  db: DbExecutor,
  campaignIds: readonly string[],
  { from, to }: { from: string; to: string },
): Promise<SpendDay[]> {
  if (campaignIds.length === 0) return [];
  return db
    .select(columns)
    .from(schema.adSpendDaily)
    .where(
      and(
        inArray(schema.adSpendDaily.campaignId, [...campaignIds]),
        gte(schema.adSpendDaily.date, from),
        lte(schema.adSpendDaily.date, to),
      ),
    );
}

/** Hours after which the last read of a platform counts as old (docs/BACKEND.md §20.3). */
export const STALE_HOURS = 26;

/** How the automatic read of each platform stands (C-20); none before the first try. */
export async function loadAdSync(db: DbExecutor, now: Date): Promise<AdSyncStatus[]> {
  const rows = await db.select().from(schema.adPlatformSync);
  const c = schema.adPlatformCampaigns;
  const unlinked = await db
    .select({ channel: c.channel, name: c.name, spendCents: c.recentSpendCents })
    .from(c)
    .innerJoin(
      schema.adPlatformSync,
      and(
        eq(schema.adPlatformSync.channel, c.channel),
        // Only those of the last whole read.
        eq(schema.adPlatformSync.lastOkAt, c.lastSeenAt),
      ),
    )
    .where(and(isNull(c.campaignId), gt(c.recentSpendCents, 0)))
    .orderBy(desc(c.recentSpendCents));
  return csvChannels.flatMap((channel) => {
    const row = rows.find((r) => r.channel === channel);
    if (!row || (row.lastOkAt === null && row.errorCode === null)) return [];
    const { lastOkAt, coveredThrough, errorCode, errorAt } = row;
    return [
      {
        channel,
        last: lastOkAt && coveredThrough ? { readAt: lastOkAt.toISOString(), through: coveredThrough } : null,
        stale: lastOkAt !== null && now.getTime() - lastOkAt.getTime() > STALE_HOURS * 3_600_000,
        leftOut: row.leftOut,
        gone: row.goneDays,
        missing: row.missingDays > 0 ? { spendCents: row.missingCents, days: row.missingDays } : null,
        extra: row.extraDays > 0 ? { spendCents: row.extraCents, days: row.extraDays } : null,
        error:
          errorCode && errorAt
            ? {
                code: adSyncErrorCodes.find((code) => code === errorCode) ?? "INTERNAL",
                at: errorAt.toISOString(),
              }
            : null,
        unlinked: unlinked
          .filter((u) => u.channel === channel)
          .map(({ name, spendCents }) => ({ name, spendCents })),
      },
    ];
  });
}

/** Everything a campaign has cost, its latest day, and when and how spend was last entered. */
export async function loadSpendTotals(
  db: DbExecutor,
): Promise<Map<string, { spendCents: number; last: SpendFreshness }>> {
  const t = schema.adSpendDaily;
  const rows = await db
    .select({
      campaignId: t.campaignId,
      spendCents: sum(t.spendCents).mapWith(Number),
      date: sql<string>`max(${t.date})::text`,
      savedAt: sql<string | Date>`max(${t.updatedAt})`,
      source: sql<SpendSource>`(array_agg(${t.source} order by ${t.updatedAt} desc, ${t.date} desc))[1]`,
    })
    .from(t)
    .groupBy(t.campaignId);
  return new Map(
    rows.map((r) => [
      r.campaignId,
      {
        spendCents: r.spendCents,
        last: { date: r.date, savedAt: new Date(r.savedAt).toISOString(), source: r.source },
      },
    ]),
  );
}

/** Days of each campaign the page carries; the form asks the server about an older one. */
export const RECENT_SPEND_DAYS = 31;

/** The latest days of every campaign, newest first. */
export async function loadSpendDays(db: DbExecutor): Promise<SpendDay[]> {
  const t = schema.adSpendDaily;
  const ranked = db.$with("ranked").as(
    db
      .select({
        ...columns,
        place: sql<number>`row_number() over (partition by ${t.campaignId} order by ${t.date} desc)`.as(
          "place",
        ),
      })
      .from(t),
  );
  const rows = await db
    .with(ranked)
    .select()
    .from(ranked)
    .where(sql`${ranked.place} <= ${RECENT_SPEND_DAYS}`)
    .orderBy(desc(ranked.date), ranked.campaignId);
  return rows.map(({ campaignId, date, source, version, ...figures }) => ({
    campaignId,
    date,
    ...figuresOf(figures),
    source,
    version,
  }));
}

export async function loadCsvColumns(db: DbExecutor): Promise<Partial<Record<CsvChannel, CsvColumns>>> {
  const rows = await db.select().from(schema.adCsvColumns);
  const result: Partial<Record<CsvChannel, CsvColumns>> = {};
  for (const channel of csvChannels) {
    const stored = parseCsvColumns(rows.find((r) => r.channel === channel)?.columns);
    if (stored) result[channel] = stored;
  }
  return result;
}
