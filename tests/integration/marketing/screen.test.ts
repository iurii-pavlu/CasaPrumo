import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { FEED_MAX, shownEvents, type LiveEvent } from "@/features/marketing/events";
import { channelRows, ratiosOf, totals } from "@/features/marketing/logic";
import type { DbExecutor } from "@/server/audit";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { loadMarketingFeed, type FeedAccess } from "@/server/marketing/events";
import { loadMarketingPeriods } from "@/server/marketing/performance";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

// C-12 on a real PostgreSQL, as the app role with row-level security: March 2027, where the demo set
// has nothing. Today is Tuesday 16/03, so last week is 08/03–14/03 and the sprint so far 10/03–16/03.
//
// Spend entered:  TMA01 Meta, Blumenau     09/03 R$ 100,00 + 12/03 R$ 50,00 + 15/03 R$ 30,00
//                 TMB01 Meta, every city   10/03 R$ 40,00
//                 TMC01 Google, Blumenau   01/02 R$ 70,00 (before every period)
// Orders paid:    TMA01 Blumenau 450,00 on 13/03; Maps Blumenau 700,00 on 14/03 at 23:30;
//                 TMA01 Blumenau 300,00 on 15/03
const NOW = new Date("2027-03-16T20:00:00Z");

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}
const idOf = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await rows<{ id: string }>(tx, query))[0]!.id;

const personOf = async (tx: DbExecutor, role: "owner" | "manager" | "contractor") =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
    )
  )[0]?.id ??
  idOf(
    tx,
    sql`insert into users (name, email, role, status) values ('Pessoa Teste', ${`${role}@test.example`}, ${role}, 'active') returning id`,
  );

let phone = 47_910_000_000;

/** A client with a lead and its first steps, and the order; paid when `paidAt` is given. */
async function sale(
  tx: DbExecutor,
  o: {
    name: string;
    source: string;
    code?: string;
    at: string;
    quoted?: boolean;
    paidAt?: string;
    cents?: number;
  },
) {
  const client = await idOf(
    tx,
    sql`insert into clients (name, phone_e164, city_id, district, source, campaign_code)
        select ${o.name}::text, ${`+55${phone++}`}::text, id, 'Vila Nova', ${o.source}::lead_source, ${o.code ?? null}::text
        from cities where slug = 'blumenau' returning id`,
  );
  const lead = await idOf(
    tx,
    sql`insert into leads (client_id, source, campaign_code, first_message_at)
        values (${client}, ${o.source}::lead_source, ${o.code ?? null}, ${o.at}::timestamptz) returning id`,
  );
  const order = await idOf(
    tx,
    sql`insert into orders (client_id, lead_id, city_id, title, status, final_amount_cents, paid_at)
        select ${client}::uuid, ${lead}::uuid, id, 'Suporte de TV', ${o.paidAt ? "paid" : "quote_sent"}::order_status,
               ${o.cents ?? null}::bigint, ${o.paidAt ?? null}::timestamptz
        from cities where slug = 'blumenau' returning id`,
  );
  const steps = o.quoted ? ["dialog_started", "lead_qualified", "quote_sent"] : ["lead_qualified"];
  for (const step of steps)
    await rows(
      tx,
      sql`insert into metric_events (ts, stage, channel, campaign_code, city_id, lead_id, order_id, source, idempotency_key)
          select ${o.at}::timestamptz, ${step}::funnel_stage, ${o.source}::lead_source, ${o.code ?? null}::text, city_id,
                 ${lead}::uuid, id, 'app', ${`c12:${order}:${step}`}
          from orders where id = ${order}`,
    );
  return { client, order };
}

async function march(tx: DbExecutor) {
  const spend = async (code: string, city: string | null, days: Record<string, number>, channel = "meta") => {
    const campaign = await idOf(
      tx,
      sql`insert into campaigns (code, name, channel, city_id)
          values (${code}, 'Teste C-12', ${channel}::campaign_channel, (select id from cities where slug = ${city})) returning id`,
    );
    for (const [day, cents] of Object.entries(days))
      await rows(
        tx,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source) values (${campaign}, ${day}, ${cents}, 'manual')`,
      );
  };
  await spend("TMA01", "blumenau", { "2027-03-09": 10_000, "2027-03-12": 5_000, "2027-03-15": 3_000 });
  await spend("TMB01", null, { "2027-03-10": 4_000 });
  await spend("TMC01", "blumenau", { "2027-02-01": 7_000 }, "google_ads");
  await rows(
    tx,
    sql`insert into sprints (name, starts_on, ends_on) values ('Teste C-12', '2027-03-10', '2027-05-09')`,
  );
  const ad = { source: "ig_ads", code: "TMA01" };
  return {
    first: await sale(tx, {
      ...ad,
      name: "Cliente Um",
      at: "2027-03-09T12:00:00Z",
      quoted: true,
      paidAt: "2027-03-13T12:00:00Z",
      cents: 45_000,
    }),
    // 14/03 at 23:30 in São Paulo is still last week.
    maps: await sale(tx, {
      source: "google_maps",
      name: "Cliente Dois",
      at: "2027-03-11T12:00:00Z",
      quoted: true,
      paidAt: "2027-03-15T02:30:00Z",
      cents: 70_000,
    }),
    second: await sale(tx, {
      ...ad,
      name: "Cliente Três",
      at: "2027-03-15T12:00:00Z",
      paidAt: "2027-03-15T18:00:00Z",
      cents: 30_000,
    }),
  };
}

const feedOf = async (tx: DbExecutor, role: "owner" | "manager", access: FeedAccess) => {
  const personId = await personOf(tx, role);
  const feed = await withRowScope(tx, rowScopeOf({ role, personId }), (sp) =>
    loadMarketingFeed(sp, NOW, access),
  );
  if (feed.kind !== "live") throw new Error("the database gives its own events");
  return feed;
};
/** The demo set keeps open complaints of its own; only March counts here. */
const inMarch = (events: readonly LiveEvent[]) => events.filter((e) => e.date >= "2027-03-01");

describe("Marketing on real data (C-12)", () => {
  it("adds up last week, the sprint and 30 days per channel, city and campaign", async () => {
    await inWorld(async (tx) => {
      await march(tx);
      for (const role of ["owner", "manager"] as const) {
        const personId = await personOf(tx, role);
        const periods = await withRowScope(tx, rowScopeOf({ role, personId }), (sp) =>
          loadMarketingPeriods(sp, NOW),
        );
        expect(periods.map((p) => [p.id, p.from, p.to])).toEqual([
          ["lastWeek", "2027-03-08", "2027-03-14"],
          ["sprint", "2027-03-10", "2027-03-16"],
          ["days30", "2027-02-15", "2027-03-16"],
        ]);
        const [lastWeek, sprint, days30] = periods;

        // Every city: 190,00 of spend, two orders of 1.150,00.
        expect(totals(channelRows(lastWeek.channels, "all"))).toEqual({
          spendCents: 19_000,
          sharedSpendCents: 0,
          leads: 2,
          quotes: 2,
          orders: 2,
          revenueCents: 115_000,
          cacCents: 9_500,
          roas: 6.1,
          avgTicketCents: 57_500,
        });
        // Blumenau: the 40,00 of the every-city campaign stand apart, so Meta's CAC is not known.
        const [meta, google, maps] = channelRows(lastWeek.channels, "blumenau");
        expect(meta).toMatchObject({
          channel: "meta",
          spendCents: 15_000,
          sharedSpendCents: 4_000,
          spendThrough: "2027-03-12",
          leads: 1,
          orders: 1,
          revenueCents: 45_000,
        });
        // None entered in the week is not R$ 0; the last day before it is named.
        expect(google).toMatchObject({ channel: "googleAds", spendCents: null, spendThrough: "2027-02-01" });
        expect(ratiosOf(meta!)).toEqual({ cacCents: null, roas: null });
        expect(maps).toMatchObject({
          channel: "googleMaps",
          spendCents: null,
          orders: 1,
          revenueCents: 70_000,
        });

        expect(lastWeek.campaigns.TMA01).toMatchObject({
          spendCents: 15_000,
          orders: 1,
          revenueCents: 45_000,
        });
        expect(lastWeek.campaigns.TMB01).toMatchObject({ spendCents: 4_000, leads: 0, orders: 0 });
        expect(sprint!.campaigns.TMA01).toMatchObject({ spendCents: 8_000, orders: 2, revenueCents: 75_000 });
        expect(days30!.campaigns.TMA01).toMatchObject({ spendCents: 18_000, orders: 2, quotes: 1 });
      }
    });
  });

  it("lists leads, paid orders, 5★ reviews, open complaints and the review goal behind its pace", async () => {
    await inWorld(async (tx) => {
      const { first, maps, second } = await march(tx);
      await rows(
        tx,
        sql`insert into reviews (order_id, client_id, rating, received_at) values
            (${first.order}, ${first.client}, 5, '2027-03-14T12:00:00Z'),
            (${maps.order}, ${maps.client}, 4, '2027-03-15T12:00:00Z')`,
      );
      // Open for a fortnight: older than the feed's week, but it still waits for an answer.
      await rows(
        tx,
        sql`insert into cases (order_id, type, status, opened_at, sla_due_at, description, resolved_at) values
            (${first.order}, 'complaint', 'open', '2027-03-02T12:00:00Z', '2027-03-03T12:00:00Z', 'Risco na parede', null),
            (${maps.order}, 'complaint', 'resolved', '2027-03-14T12:00:00Z', '2027-03-15T12:00:00Z', 'Já resolvido', '2027-03-15T11:00:00Z')`,
      );
      await rows(
        tx,
        sql`insert into leads (source, first_message_at) values ('instagram_dm', '2027-03-16T12:00:00Z')`,
      );
      // On day 7 of 61: 1 review of 15 is behind the pace, 1 ad lead of 1 is not.
      await rows(
        tx,
        sql`with o as (insert into objectives (sprint_id, position, title_ru)
                       select id, 1, 'Teste' from sprints where name = 'Teste C-12' returning id)
            insert into key_results (objective_id, position, label_ru, label_pt, unit, target_value, metric_binding)
            select id, 1, '15 отзывов 5★', '15 avaliações 5★', 'count'::kr_unit, 15, 'five_star_reviews' from o
            union all select id, 2, 'Заявка с рекламы', 'Lead de anúncio', 'count'::kr_unit, 1, 'ig_ads_leads' from o`,
      );
      await rows(tx, sql`update clients set deleted_at = now() where id = ${second.client}`);

      const owner = await feedOf(tx, "owner", { orders: true, goals: true });
      const events = inMarch(owner.events);
      expect(events.map((e) => [e.type, e.date])).toEqual([
        ["risk", "2027-03-16"],
        ["lead", "2027-03-16"],
        ["paid", "2027-03-15"],
        ["lead", "2027-03-15"],
        ["paid", "2027-03-14"],
        ["review", "2027-03-14"],
        ["paid", "2027-03-13"],
        ["lead", "2027-03-11"],
        ["complaint", "2027-03-02"],
      ]);
      // 14 reviews left, 55 days from 16/03 to 09/05.
      expect(events[0]).toMatchObject({ metric: "five_star_reviews", current: 1, target: 15, perWeek: 2 });
      expect(events[1]).toMatchObject({ noPhoneYet: true, client: null, order: null });
      // The deleted client's name and district are gone from the feed; the money stays.
      expect(events[2]).toMatchObject({ client: null, amountCents: 30_000 });
      expect(events[3]).toMatchObject({ client: null, district: null, noPhoneYet: false });
      expect(events[5]).toMatchObject({ client: "Cliente Um", title: "Suporte de TV" });
      expect(events[7]).toMatchObject({ client: "Cliente Dois", district: "Vila Nova", cityId: "blumenau" });
      expect(events[8]).toMatchObject({ description: "Risco na parede", overdue: true });
      expect(JSON.stringify(owner)).not.toMatch(/\+55\d/);

      // The manager sees the same; what the reader may not open stays out, by default everything.
      const manager = await feedOf(tx, "manager", { orders: true, goals: true });
      expect(manager.events).toEqual(owner.events);
      expect((await feedOf(tx, "manager", { goals: true })).events.map((e) => e.type)).toEqual(["risk"]);
      expect((await feedOf(tx, "manager", { orders: true })).events.some((e) => e.type === "risk")).toBe(
        false,
      );
      expect((await feedOf(tx, "manager", {})).events).toEqual([]);
    });
  });

  it("keeps an old open complaint when many newer events came", async () => {
    await inWorld(async (tx) => {
      const { first } = await march(tx);
      await rows(
        tx,
        sql`insert into cases (order_id, type, opened_at, sla_due_at, description) values
            (${first.order}, 'complaint', '2027-01-20T12:00:00Z', '2027-01-21T12:00:00Z', 'Reclamação antiga')`,
      );
      await rows(
        tx,
        sql`insert into leads (source, first_message_at)
            select 'instagram_dm', '2027-03-16T12:00:00Z'::timestamptz - n * interval '1 minute' from generate_series(0, 24) n`,
      );
      const feed = await feedOf(tx, "owner", { orders: true });
      const shown = shownEvents(feed.events, "all");
      expect(shown.more).toBe(true);
      expect(shown.events.filter((e) => e.type === "lead")).toHaveLength(FEED_MAX);
      expect(shown.events).toContainEqual(
        expect.objectContaining({ type: "complaint", description: "Reclamação antiga", overdue: true }),
      );
    });
  });

  it("a contractor reads nothing of it, and the owner gets no demo figures", async () => {
    await inWorld(async (tx) => {
      const contractor = rowScopeOf({ role: "contractor", personId: await personOf(tx, "contractor") });
      await expect(dbRepositories(tx, contractor).marketing.load({ orders: true })).rejects.toMatchObject({
        status: 403,
      });
      const owner = rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") });
      const data = await dbRepositories(tx, owner).marketing.load();
      expect(data).toMatchObject({ onServer: true, siteWeeks: null, socialWeek: null });
      expect(data.feed).toEqual({ kind: "live", events: [] });
    });
  });
});
