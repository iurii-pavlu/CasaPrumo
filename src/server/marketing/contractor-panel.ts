/**
 * The contractor panel on real data (S-25, C-15): one contractor's campaigns
 * with what they cost and brought in the period, and their tasks of the week.
 *
 * - **Who:** a contractor gets their own panel and no other; the owner any
 *   contractor's (the preview); every other role is refused, whatever the role
 *   matrix says (`canSeeContractorPanel`).
 * - **Two lines, as invariant 6 asks:** the queries here name the contractor,
 *   and row-level security repeats it (migration 0054): a contractor reads own
 *   rows of `campaigns` and `ad_spend_daily`, and no lead, order or event.
 * - **Figures** come from `v_contractor_stats` (docs/BACKEND.md §11.1), sums per
 *   day and campaign with the attribution of `v_channel_performance`, so the
 *   panel's CAC is the one Metrics shows. No client, phone or order is read.
 *
 * Call it inside `withRowScope`.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ContractorPanelData, PanelQuery, SpendThrough } from "@/features/contractor/data";
import { panelRange } from "@/features/contractor/data";
import { panelKpis, toPanelCampaign } from "@/features/contractor/panel";
import { campaignChannels } from "@/features/marketing/campaign-logic";
import { canSeeContractorPanel } from "@/lib/permissions";
import { AccessDenied } from "@/server/access/errors";
import type { RowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { loadGoalsData } from "@/server/repositories/db/goals";
import { citySlugs, localDate, typed } from "@/server/repositories/db/shared";

/** One campaign's sums; `spend` is null when no day of the period has spend entered. */
interface CampaignSums {
  spend: number | null;
  /** The latest day with spend entered up to the period's end, also one before the period. */
  spendThrough: string | null;
  leads: number;
  quotes: number;
  paid: number;
  revenue: number;
}

async function sumsByCode(
  db: DbExecutor,
  { from, to }: { from: string; to: string },
): Promise<Map<string, CampaignSums>> {
  const { rows } = await db.execute<Record<string, string | null>>(sql`
    select campaign_code as code,
           sum(spend_cents) filter (where day >= ${from}::date) as spend,
           (max(day) filter (where spend_cents is not null))::text as through,
           coalesce(sum(leads) filter (where day >= ${from}::date), 0) as leads,
           coalesce(sum(quotes) filter (where day >= ${from}::date), 0) as quotes,
           coalesce(sum(paid) filter (where day >= ${from}::date), 0) as paid,
           coalesce(sum(revenue_cents) filter (where day >= ${from}::date), 0) as revenue
    from reporting.v_contractor_stats
    where day <= ${to}::date
    group by campaign_code`);
  return new Map(
    rows.map((r) => [
      r.code!,
      {
        spend: r.spend === null ? null : Number(r.spend),
        spendThrough: r.through,
        leads: Number(r.leads),
        quotes: Number(r.quotes),
        paid: Number(r.paid),
        revenue: Number(r.revenue),
      },
    ]),
  );
}

export async function loadContractorPanel(
  db: DbExecutor,
  scope: RowScope,
  query: PanelQuery,
  now: Date = new Date(),
): Promise<ContractorPanelData> {
  if (scope.role !== "owner" && scope.role !== "contractor") throw new AccessDenied(403);
  // Another contractor's panel is refused, not swapped for the own one: a report never has another name.
  if (query.contractorId !== null && !canSeeContractorPanel(scope.role, scope.personId, query.contractorId))
    throw new AccessDenied(403);

  const contractors = await db
    .select({ id: schema.users.id, name: schema.users.name, work: schema.users.contractorWork })
    .from(schema.users)
    .where(
      and(
        eq(schema.users.role, "contractor"),
        scope.role === "contractor" ? eq(schema.users.id, scope.personId) : undefined,
      ),
    )
    .orderBy(asc(schema.users.name), asc(schema.users.id));
  const choices = contractors.map((c) => ({ id: c.id, name: typed(c.name) }));
  const contractor = query.contractorId
    ? contractors.find((c) => c.id === query.contractorId)
    : // The panel is about campaigns first: the owner's preview opens on an ads contractor.
      (contractors.find((c) => c.work.includes("ads")) ?? contractors[0]);
  if (!contractor) return { choices, period: query.period, shown: null };

  const range = panelRange(query.period, localDate(now));
  // Campaigns are ads work; a contractor who only makes content has none to show.
  const campaigns = contractor.work.includes("ads")
    ? await db
        .select()
        .from(schema.campaigns)
        .where(eq(schema.campaigns.contractorId, contractor.id))
        .orderBy(desc(schema.campaigns.active), asc(schema.campaigns.code))
    : [];
  const sums = campaigns.length > 0 ? await sumsByCode(db, range) : new Map<string, CampaignSums>();
  const slugs = await citySlugs(db);
  const rows = campaigns.map((c) => {
    const s = sums.get(c.code);
    return toPanelCampaign({
      code: c.code,
      name: c.name,
      channel: c.channel,
      cityId: c.cityId === null ? null : (slugs.get(c.cityId) ?? null),
      status: c.active ? "active" : "closed",
      spendCents: s?.spend ?? null,
      leads: s?.leads ?? 0,
      quotes: s?.quotes ?? 0,
      orders: s?.paid ?? 0,
      revenueCents: s?.revenue ?? 0,
    });
  });
  const spendThrough = campaignChannels.flatMap((channel): SpendThrough[] => {
    const days = campaigns
      .filter((c) => c.channel === channel)
      .flatMap((c) => sums.get(c.code)?.spendThrough ?? []);
    return days.length > 0 ? [{ channel, date: days.sort().at(-1)! }] : [];
  });

  // The tasks as Goals shows them: this week's, and those without a date.
  const goals = await loadGoalsData(db, scope, now);
  return {
    choices,
    period: query.period,
    shown: {
      panel: {
        contractorId: contractor.id,
        period: range,
        kpis: panelKpis(rows),
        campaigns: rows,
        tasks: goals.weekTasks.filter((t) => t.assigneeId === contractor.id),
      },
      work: contractor.work,
      krLabels: goals.krShortLabels,
      spendThrough,
    },
  };
}
