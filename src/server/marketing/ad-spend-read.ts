/** Reads of ad spend (C-04): campaign totals, the latest days, and the remembered CSV columns. */
import { and, desc, gte, inArray, lte, sql, sum } from "drizzle-orm";
import * as schema from "@/db/schema";
import { parseCsvColumns, type CsvColumns } from "@/features/marketing/ad-csv";
import {
  csvChannels,
  spendKey,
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
