/**
 * A week of March 2027, where the demo set has nothing, with every total worked out by hand: the
 * ad spend, leads and orders behind the CAC (C-07) and the daily values (C-13).
 *
 * Spend entered (São Paulo days 10–16/03, today is 16/03):
 *   TSA01 Meta    10/03 R$ 100,00 + 12/03 R$ 50,00  = R$ 150,00  (09/03 R$ 999,00 is the week before)
 *   TSB01 Google  11/03 R$ 30,00
 *   TSC01 other   10/03 R$ 20,01
 *   TSD01 Maps    10/03 R$ 0,00 (entered as zero)
 *   all                                            = R$ 200,01
 * Orders paid in the week:
 *   Meta      450,00 (TSA01, 12/03 at 23:30) + 300,00 (TSA01) + 250,00 (no code) = 3 orders, R$ 1.000,00
 *   referral  600,00 (its client once came by TSA01)                              = 1 order
 *   Maps      700,00 (no lead: the client's source)                               = 1 order
 *   all                                                                           = 5 orders, R$ 2.300,00
 * CAC: Meta 150,00 ÷ 3 = 50,00; TSA01 150,00 ÷ 2 = 75,00; blended 200,01 ÷ 5 = 40,002 → 40,00.
 * ROAS: Meta 1.000 ÷ 150 = 6,67 → 6,7; TSA01 750 ÷ 150 = 5; blended 2.300 ÷ 200,01 = 11,499… → 11,5.
 */
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/server/audit";
import { asOwner } from "../installer/world";

export const WEEK = { from: "2027-03-10", to: "2027-03-16" };
export const NOW = new Date("2027-03-16T20:00:00Z");

const ROLLBACK = new Error("rolled back on purpose");
/** Each inner transaction of `queryMetrics` is a savepoint undone after its answer (it changes the role). */
export const inside = (tx: DbExecutor) => ({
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

export async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}
export const idOf = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await rows<{ id: string }>(tx, query))[0]!.id;

/** An active person of the role; the demo set may have none. */
export const personOf = async (tx: DbExecutor, role: "owner" | "manager") =>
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

export async function week(tx: DbExecutor) {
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

/** Margins of two of the five orders: 228,25 and 150,50 → 189,375 on average, before ads. */
export async function weekMargins(tx: DbExecutor, { first, second }: { first: string; second: string }) {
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
}
