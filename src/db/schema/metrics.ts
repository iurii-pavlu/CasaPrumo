/**
 * The one event stream of the funnel (docs/BACKEND.md §2 "Metrics", §20.1,
 * B-05b). The service that causes a funnel step writes its event in the same
 * transaction (B-34); metric views and daily snapshots read from here.
 *
 * Events are facts: the app role adds them but does not change or delete them
 * (migration 0008). `idempotency_key` keeps a replayed webhook or job from
 * counting a step twice (e.g. `paid:<payment id>`).
 */
import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant } from "./columns";
import { funnelStage, leadSource, metricEventSource } from "./enums";
import { cities } from "./geography";
import { orders } from "./orders";
import { clients, leads } from "./sales";

export const metricEvents = pgTable(
  "metric_events",
  {
    id: id(),
    /** When the step happened (not when it was recorded). */
    ts: instant("ts").notNull().defaultNow(),
    stage: funnelStage("stage").notNull(),
    /** Acquisition channel, same values as `leads.source`. */
    channel: leadSource("channel"),
    campaignCode: text("campaign_code"),
    cityId: uuid("city_id").references(() => cities.id, { onDelete: "restrict" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "restrict" }),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    /** Money of the step (quote total, payment), centavos. */
    valueCents: bigint("value_cents", { mode: "number" }),
    source: metricEventSource("source").notNull(),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("metric_events_idempotency_key").on(t.idempotencyKey),
    index("metric_events_stage_ts_idx").on(t.stage, t.ts),
    index("metric_events_city_ts_idx").on(t.cityId, t.ts),
    index("metric_events_channel_ts_idx").on(t.channel, t.ts),
    index("metric_events_order_idx").on(t.orderId),
    check(
      "metric_events_campaign_format",
      sql`${t.campaignCode} is null or ${t.campaignCode} ~ '^[A-Z0-9]{2,12}$'`,
    ),
    check("metric_events_value", sql`${t.valueCents} is null or ${t.valueCents} >= 0`),
    // Steps of an order carry it; a payment carries its amount.
    check(
      "metric_events_order_steps",
      sql`${t.stage} not in ('quote_sent', 'quote_accepted', 'paid', 'repeat_order') or ${t.orderId} is not null`,
    ),
    check("metric_events_paid_value", sql`${t.stage} <> 'paid' or ${t.valueCents} is not null`),
  ],
);
