import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { campaignChannels, sourceOfCampaign } from "@/features/marketing/campaign-logic";
import { cacCents, marginToCac } from "@/features/metrics/logic";
import type { DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope, withRowScope } from "@/server/access/rows";
import { queryMetrics } from "@/server/reporting/metrics";
import { loadMetricsData } from "@/server/repositories/db/metrics";
import { asOwner, inWorld } from "../installer/world";

// C-07 on a real PostgreSQL, as the app role with row-level security: a week of March 2027, where the
// demo set has nothing, with every total worked out by hand. The screen and `query_metrics` read one
// view, so both must give these figures.
//
// Spend entered (São Paulo days 10–16/03, today is 16/03):
//   TSA01 Meta    10/03 R$ 100,00 + 12/03 R$ 50,00  = R$ 150,00  (09/03 R$ 999,00 is the week before)
//   TSB01 Google  11/03 R$ 30,00
//   TSC01 other   10/03 R$ 20,01
//   TSD01 Maps    10/03 R$ 0,00 (entered as zero)
//   all                                            = R$ 200,01
// Orders paid in the week:
//   Meta      450,00 (TSA01, 12/03 at 23:30) + 300,00 (TSA01) + 250,00 (no code) = 3 orders, R$ 1.000,00
//   referral  600,00 (its client once came by TSA01)                              = 1 order
//   Maps      700,00 (no lead: the client's source)                               = 1 order
//   Google    500,00 (its lead says «other» but carries TSB01: the campaign wins)  = 1 order
//   all                                                                           = 6 orders, R$ 2.800,00
// CAC: Meta 150,00 ÷ 3 = 50,00; TSA01 150,00 ÷ 2 = 75,00; Google 30,00 ÷ 1 = 30,00; Maps 0,00 ÷ 1 = 0,00;
//   blended 200,01 ÷ 6 = 33,335 → 33,34 (whole centavos, half up).
// ROAS: Meta 1.000 ÷ 150 = 6,67 → 6,7; TSA01 750 ÷ 150 = 5; Google 500 ÷ 30 = 16,67 → 16,7;
//   blended 2.800 ÷ 200,01 = 13,999… → 14.

const WEEK = { from: "2027-03-10", to: "2027-03-16" };
const NOW = new Date("2027-03-16T20:00:00Z");

const ROLLBACK = new Error("rolled back on purpose");
/** Each inner transaction of `queryMetrics` is a savepoint undone after its answer (it changes the role). */
const inside = (tx: DbExecutor) => ({
  async transaction<T>(fn: (sp: DbExecutor) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await tx.transaction(async (sp) => {
        out = await fn(sp);
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) throw error;
    }
    return out as T;
  },
});

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}
const idOf = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await rows<{ id: string }>(tx, query))[0]!.id;

/** An active person of the role; the demo set may have none. */
const personOf = async (tx: DbExecutor, role: "owner" | "manager") =>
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

let phone = 47_900_000_000;
interface Sale {
  /** The client's own source and campaign. */
  client: { source: string; code?: string };
  /** The order's lead; none for an order typed without one. */
  lead?: { source: string; code?: string };
  cents: number;
  /** Null: the order waits for its payment. */
  paidAt: string | null;
  deleted?: boolean;
}

/** A client, their lead (with its first two funnel steps) and an order. */
async function sale(tx: DbExecutor, { client, lead, cents, paidAt, deleted }: Sale): Promise<string> {
  const clientId = await idOf(
    tx,
    sql`insert into clients (name, phone_e164, city_id, source, campaign_code)
        select 'Cliente Teste', ${`+55${phone++}`}::text, id, ${client.source}::lead_source, ${client.code ?? null}::text
        from cities where slug = 'blumenau' returning id`,
  );
  const leadId = lead
    ? await idOf(
        tx,
        sql`insert into leads (client_id, source, campaign_code, first_message_at)
            values (${clientId}, ${lead.source}::lead_source, ${lead.code ?? null}, '2027-03-10T15:00:00Z') returning id`,
      )
    : null;
  const orderId = await idOf(
    tx,
    sql`insert into orders (client_id, lead_id, city_id, title, status, final_amount_cents, paid_at, deleted_at)
        select ${clientId}::uuid, ${leadId}::uuid, id, 'Cortina na sala', ${paidAt ? "paid" : "awaiting_payment"}::order_status,
               ${cents}::bigint, ${paidAt}::timestamptz, ${deleted ? paidAt : null}::timestamptz
        from cities where slug = 'blumenau' returning id`,
  );
  if (lead)
    // As `recordLeadSteps` writes them: a lead without a code took its client's.
    await rows(
      tx,
      sql`insert into metric_events (ts, stage, channel, campaign_code, lead_id, order_id, source, idempotency_key)
          select '2027-03-10T15:00:00Z'::timestamptz, s::funnel_stage, ${lead.source}::lead_source,
                 ${lead.code ?? client.code ?? null}::text, ${leadId}::uuid, ${orderId}::uuid, 'app', 'c07:' || ${orderId}::text || s
          from unnest(array['dialog_started', 'lead_qualified', 'quote_accepted']) as s`,
    );
  return orderId;
}

async function week(tx: DbExecutor) {
  const spend = async (code: string, channel: string, days: Record<string, number>) => {
    const campaign = await idOf(
      tx,
      sql`insert into campaigns (code, name, channel) values (${code}, 'Teste C-07', ${channel}::campaign_channel) returning id`,
    );
    for (const [day, cents] of Object.entries(days))
      await rows(
        tx,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source) values (${campaign}, ${day}, ${cents}, 'manual')`,
      );
  };
  await spend("TSA01", "meta", { "2027-03-09": 99_900, "2027-03-10": 10_000, "2027-03-12": 5_000 });
  await spend("TSB01", "google_ads", { "2027-03-11": 3_000 });
  await spend("TSC01", "other", { "2027-03-10": 2_001 });
  await spend("TSD01", "google_maps", { "2027-03-10": 0 });

  const ad = { source: "ig_ads", code: "TSA01" };
  const first = await sale(tx, { client: ad, lead: ad, cents: 45_000, paidAt: "2027-03-13T02:30:00Z" });
  const second = await sale(tx, { client: ad, lead: ad, cents: 30_000, paidAt: "2027-03-16T13:00:00Z" });
  await sale(tx, {
    client: { source: "ig_ads" },
    lead: { source: "ig_ads" },
    cents: 25_000,
    paidAt: "2027-03-14T13:00:00Z",
  });
  await sale(tx, {
    client: ad,
    lead: { source: "referral" },
    cents: 60_000,
    paidAt: "2027-03-13T13:00:00Z",
  });
  await sale(tx, { client: { source: "google_maps" }, cents: 70_000, paidAt: "2027-03-15T13:00:00Z" });
  await sale(tx, {
    client: { source: "other", code: "TSB01" },
    lead: { source: "other", code: "TSB01" },
    cents: 50_000,
    paidAt: "2027-03-14T18:00:00Z",
  });
  // Not counted: 09/03 at 23:59 in São Paulo, a deleted order, and one whose payment was cancelled or
  // given back: its `paid` step stays in the append-only stream, the order waits for its money again.
  await sale(tx, { client: ad, lead: ad, cents: 80_000, paidAt: "2027-03-10T02:59:00Z" });
  await sale(tx, { client: ad, cents: 80_000, paidAt: "2027-03-12T13:00:00Z", deleted: true });
  const unpaid = await sale(tx, { client: ad, cents: 80_000, paidAt: null });
  await rows(
    tx,
    sql`insert into metric_events (ts, stage, channel, campaign_code, order_id, value_cents, source, idempotency_key)
        values ('2027-03-12T13:00:00Z', 'paid', 'ig_ads', 'TSA01', ${unpaid}, 80000, 'job', 'c07:unpaid')`,
  );
  return { first, second };
}

describe("CAC per channel (C-07)", () => {
  it("query_metrics gives the totals worked out by hand, over all channels, per channel and per campaign", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      for (const role of ["owner", "manager"] as const) {
        const person = await personOf(tx, role);
        const ask = (metric: string, groupBy?: "channel" | "campaign" | "city" | "day") =>
          queryMetrics(inside(tx), person, { metric, period: WEEK, groupBy }, NOW);
        const groups = async (metric: string, groupBy: "channel" | "campaign") =>
          Object.fromEntries((await ask(metric, groupBy)).groups!.map((g) => [g.group, g.value]));

        expect(await ask("ad_spend")).toMatchObject({ value: 20_001, unit: "cents" });
        expect(await groups("ad_spend", "channel")).toEqual({
          ig_ads: 15_000,
          google_ads: 3_000,
          google_maps: 0,
          other: 2_001,
        });

        expect(await ask("cac")).toMatchObject({
          value: 3_334,
          counts: { value: 20_001, per: 6 },
          n: 6,
          fewData: true,
        });
        // Spend entered as zero is R$ 0; none entered, or no order paid, is not known.
        expect(await groups("cac", "channel")).toEqual({
          ig_ads: 5_000,
          google_ads: 3_000,
          google_maps: 0,
          other: null,
          referral: null,
        });
        expect(await groups("cac", "campaign")).toEqual({
          "": null,
          TSA01: 7_500,
          TSB01: 3_000,
          TSC01: null,
          TSD01: null,
        });

        expect(await ask("roas")).toMatchObject({
          value: 14,
          counts: { value: 280_000, per: 20_001 },
          n: 6,
          fewData: true,
          unit: "ratio",
        });
        expect(await groups("roas", "channel")).toMatchObject({
          ig_ads: 6.7,
          google_ads: 16.7,
          google_maps: null,
          referral: null,
        });
        expect(await groups("roas", "campaign")).toMatchObject({ TSA01: 5, "": null });

        // The same orders and money as the metrics over `v_orders`.
        expect(await ask("orders_paid")).toMatchObject({ value: 6 });
        expect(await ask("revenue")).toMatchObject({ value: 280_000 });

        // A campaign of every city belongs to no city; a metric over leads has no channel.
        await expect(ask("cac", "city")).rejects.toMatchObject({ code: "INVALID" });
        await expect(ask("leads", "channel")).rejects.toMatchObject({ code: "INVALID" });
      }
    });
  });

  it("Metrics shows the same figures, the last day with spend, and the margin to the owner only", async () => {
    await inWorld(async (tx) => {
      const { first, second } = await week(tx);
      await rows(
        tx,
        sql`insert into sprints (name, starts_on, ends_on) values ('Teste C-07', '2027-03-10', '2027-05-09')`,
      );
      // Margins of two of the six orders: 228,25 and 150,50 → 189,375 on average, before ads.
      const margin = (order: string, revenue: number, parts: number[], cents: number) => {
        const [installerCents, consumablesCents, travelCostCents, taxCents] = parts;
        return rows(
          tx,
          sql`insert into order_margins (order_id, revenue_cents, margin_cents, margin_bp, revenue_source, breakdown, reason, paid_at, computed_at)
              select id, ${revenue}::bigint, ${cents}::bigint, ${Math.round((cents * 10_000) / revenue)}::int, 'final_amount',
                     ${JSON.stringify({ installerCents, consumablesCents, travelCostCents, taxCents, adCostCents: 0 })}::jsonb,
                     'close', paid_at, paid_at
              from orders where id = ${order}`,
        );
      };
      await margin(first, 45_000, [18_000, 2_000, 1_500, 675], 22_825);
      await margin(second, 30_000, [12_000, 1_000, 1_500, 450], 15_050);

      const load = async (role: "owner" | "manager") => {
        const personId = await personOf(tx, role);
        return withRowScope(tx, rowScopeOf({ role, personId }), (sp) =>
          loadMetricsData(sp, NOW, { margin: role === "owner" }),
        );
      };
      const owner = await load("owner");
      expect(
        owner.channels.map((c) => [
          c.channel,
          c.spendCents,
          c.spendLate,
          c.leads,
          c.agreed,
          c.paid,
          c.revenueCents,
          cacCents(c),
        ]),
      ).toEqual([
        // Four leads of 10/03: three orders paid in the week, one paid the evening before it.
        ["metaWhatsapp", 15_000, "2027-03-12", 4, 4, 3, 100_000, 5_000],
        ["instagramBot", null, null, 0, 0, 0, 0, null],
        ["googleAds", 3_000, "2027-03-11", 1, 1, 1, 50_000, 3_000],
        ["googleMaps", 0, "2027-03-10", 0, 0, 1, 70_000, 0],
        ["referrals", null, null, 1, 1, 1, 60_000, null],
        ["aiAssistants", null, null, 0, 0, 0, 0, null],
        ["partnersB2b", null, null, 0, 0, 0, 0, null],
        ["other", 2_001, "2027-03-10", 0, 0, 0, 0, null],
      ]);

      const unit = owner.unitEconomics;
      expect(unit).toMatchObject({
        paidOrders: 6,
        avgTicketCents: 46_667,
        margin: {
          orders: 2,
          revenueCents: 37_500,
          installerCents: 15_000,
          consumablesCents: 1_500,
          travelCents: 1_500,
          taxCents: 563,
          marginCents: 18_938,
        },
        blended: { spendCents: 20_001, paid: 6, spendLate: "2027-03-10" },
      });
      expect(unit.channels.map((c) => [c.channel, cacCents(c)])).toEqual([
        ["metaWhatsapp", 5_000],
        ["googleAds", 3_000],
        ["googleMaps", 0],
        ["other", null],
      ]);
      expect(cacCents(unit.blended)).toBe(3_334);
      // 189,38 ÷ 50,00
      expect(marginToCac(18_938, unit.channels[0]!)).toBeCloseTo(3.7876, 4);

      const manager = await load("manager");
      expect(manager.channels).toEqual(owner.channels);
      expect(manager.unitEconomics).toEqual({ ...unit, margin: "hidden" });

      // A finished sprint stops on its last day: the orders of 15/03 and 16/03 are left out.
      await rows(tx, sql`update sprints set ends_on = '2027-03-14' where name = 'Teste C-07'`);
      expect((await load("owner")).unitEconomics).toMatchObject({
        paidOrders: 4,
        margin: { orders: 1, marginCents: 22_825 },
        blended: { spendCents: 20_001, paid: 4 },
      });
    });
  });

  it("a campaign's spend falls under the lead source its links give", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") }));
      const { rows: found } = await tx.execute<{ campaign: string; channel: string }>(
        sql`select distinct c.channel::text as campaign, v.channel from reporting.v_channel_performance v
            join campaigns c on c.code = v.campaign_code where v.spend_cents is not null`,
      );
      expect(Object.fromEntries(found.map((r) => [r.campaign, r.channel]))).toEqual(
        Object.fromEntries(campaignChannels.map((c) => [c, sourceOfCampaign(c)])),
      );
    });
  });
});
