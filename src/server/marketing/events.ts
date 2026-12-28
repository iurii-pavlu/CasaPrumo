/**
 * The events feed of Marketing (S-16, C-12), newest first: leads, orders paid
 * and 5★ reviews of the last 7 São Paulo days (today included), complaints not
 * yet resolved whatever their age, and the key results of Marketing that are
 * behind their pace. Read under the reader's row scope; the page asks for the
 * order events only when the reader may open Orders, and for the risks only
 * when they may open Goals. Names only: no phone, no address.
 */
import { sql } from "drizzle-orm";
import type { CityId } from "@/demo/types";
import {
  neededPerWeek,
  type LiveEvent,
  type MarketingFeed,
  type RiskMetric,
} from "@/features/marketing/events";
import type { DbExecutor } from "@/server/audit/types";
import { FIVE_STAR_REVIEWS_METRIC, IG_ADS_LEADS_METRIC } from "@/server/goals/metric-keys";
import { sprintStartInstant } from "@/server/goals/metric-values";
import { keyResultsBehind } from "@/server/goals/pace";
import type { LeadSource } from "@/server/metrics/channels";
import { localDate, orderNumber, sourceLabel } from "@/server/repositories/db/shared";

/** Days of the feed, today included. */
const FEED_DAYS = 7;
/**
 * At most this many of each kind of the week's facts, far more than the screen shows for any city
 * (`shownEvents`). Complaints have no limit: every one not resolved stays.
 */
const READ_MAX = 200;
/** A complaint's own words, cut for a card; the whole text is in the case. */
const DESCRIPTION_MAX = 140;

const riskMetrics: readonly string[] = [FIVE_STAR_REVIEWS_METRIC, IG_ADS_LEADS_METRIC] satisfies RiskMetric[];

const cut = (text: string) =>
  text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`;

type Timed = { at: number; event: LiveEvent };

/** The columns every order event has: whose, what and where; a deleted client has no name. */
interface FactsRow extends Record<string, unknown> {
  id: string;
  at: string | Date;
  city: string | null;
  client: string | null;
  title: string | null;
  number: number | null;
}

const factsOf = (r: FactsRow) => ({
  id: r.id,
  date: localDate(new Date(r.at)),
  cityId: r.city as CityId | null,
  client: r.client,
  title: r.title,
  order: r.number === null ? null : orderNumber(r.number),
});

const timed = (r: FactsRow, event: LiveEvent): Timed => ({ at: new Date(r.at).getTime(), event });

async function orderEvents(db: DbExecutor, from: Date, now: Date): Promise<Timed[]> {
  const leads = await db.execute<
    FactsRow & { district: string | null; source: LeadSource; campaign: string | null; no_client: boolean }
  >(sql`
    select l.id, l.first_message_at as at, ci.slug as city, c.name as client, c.district,
           o.title, o.number, l.source, l.campaign_code as campaign, l.client_id is null as no_client
    from leads l
    left join clients c on c.id = l.client_id and c.deleted_at is null
    left join lateral (
      select number, title, city_id from orders
      where lead_id = l.id and deleted_at is null
      order by created_at, number limit 1
    ) o on true
    left join cities ci on ci.id = coalesce(o.city_id, c.city_id)
    where l.deleted_at is null and l.status <> 'duplicate'
      and l.first_message_at >= ${from} and l.first_message_at <= ${now}
    order by l.first_message_at desc limit ${READ_MAX}`);
  const paid = await db.execute<FactsRow & { amount: string | null; by_hand: boolean }>(sql`
    select o.id, o.paid_at as at, ci.slug as city, c.name as client, o.title, o.number,
           o.final_amount_cents as amount, o.paid_override_by is not null as by_hand
    from orders o
    left join clients c on c.id = o.client_id and c.deleted_at is null
    join cities ci on ci.id = o.city_id
    where o.status = 'paid' and o.deleted_at is null and o.paid_at >= ${from} and o.paid_at <= ${now}
    order by o.paid_at desc limit ${READ_MAX}`);
  const reviews = await db.execute<FactsRow>(sql`
    select r.id, r.received_at as at, ci.slug as city, c.name as client, o.title, o.number
    from reviews r
    left join orders o on o.id = r.order_id and o.deleted_at is null
    left join clients c on c.id = coalesce(r.client_id, o.client_id) and c.deleted_at is null
    left join cities ci on ci.id = coalesce(o.city_id, c.city_id)
    where r.deleted_at is null and r.rating = 5 and r.received_at >= ${from} and r.received_at <= ${now}
    order by r.received_at desc limit ${READ_MAX}`);
  const complaints = await db.execute<FactsRow & { description: string; due: string | Date }>(sql`
    select k.id, k.opened_at as at, ci.slug as city, c.name as client, o.title, o.number,
           k.description, k.sla_due_at as due
    from cases k
    join orders o on o.id = k.order_id and o.deleted_at is null
    left join clients c on c.id = o.client_id and c.deleted_at is null
    join cities ci on ci.id = o.city_id
    where k.deleted_at is null and k.type = 'complaint' and k.status <> 'resolved'
    order by k.opened_at desc`);

  return [
    ...leads.rows.map((r) =>
      timed(r, {
        ...factsOf(r),
        type: "lead",
        district: r.client === null ? null : r.district,
        source: sourceLabel(r.source, r.campaign),
        noPhoneYet: r.no_client,
      }),
    ),
    ...paid.rows.map((r) =>
      timed(r, {
        ...factsOf(r),
        type: "paid",
        amountCents: r.amount === null ? null : Number(r.amount),
        byHand: r.by_hand,
      }),
    ),
    ...reviews.rows.map((r) => timed(r, { ...factsOf(r), type: "review" })),
    ...complaints.rows.map((r) =>
      timed(r, {
        ...factsOf(r),
        type: "complaint",
        caseId: r.id,
        description: cut(r.description),
        dueAt: new Date(r.due).toISOString(),
        overdue: new Date(r.due) < now,
      }),
    ),
  ];
}

async function risks(db: DbExecutor, today: string, now: Date): Promise<Timed[]> {
  const behind = await keyResultsBehind(db, today, now);
  return behind
    .filter((kr) => kr.metric !== null && riskMetrics.includes(kr.metric))
    .map((kr) => ({
      // As of now, so a risk stays above the facts of the day.
      at: now.getTime(),
      event: {
        id: kr.id,
        date: today,
        cityId: null,
        type: "risk",
        metric: kr.metric as RiskMetric,
        label: { ru: kr.labelRu, "pt-BR": kr.labelPt },
        current: kr.current,
        target: kr.target,
        perWeek: neededPerWeek(kr.current, kr.target, today, kr.endsOn),
      },
    }));
}

/** What the reader may open beside Marketing; each part of the feed stays out unless asked for. */
export interface FeedAccess {
  orders?: boolean;
  goals?: boolean;
}

export async function loadMarketingFeed(
  db: DbExecutor,
  now: Date,
  { orders = false, goals = false }: FeedAccess = {},
): Promise<MarketingFeed> {
  const today = localDate(now);
  const from = new Date(sprintStartInstant(today).getTime() - (FEED_DAYS - 1) * 86_400_000);
  const all = [
    ...(goals ? await risks(db, today, now) : []),
    ...(orders ? await orderEvents(db, from, now) : []),
  ].sort((a, b) => b.at - a.at);
  return { kind: "live", events: all.map((e) => e.event) };
}
