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
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant } from "./columns";
import {
  funnelStage,
  leadSource,
  metricDirection,
  metricEventSource,
  metricStage,
  metricUnit,
} from "./enums";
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

/**
 * The metric registry (C-11, docs/BACKEND.md §20.1): one row per metric of
 * `src/features/metrics/definitions.ts`, written by the migrations. The app's
 * login only reads it: the figures are counted in the code, so a definition
 * changes together with it.
 */
export const metricDefinitions = pgTable(
  "metric_definitions",
  {
    /** As in `query_metrics`, e.g. `orders_paid`. */
    key: text("key").primaryKey(),
    nameRu: text("name_ru").notNull(),
    namePt: text("name_pt").notNull(),
    /** The reporting view or table the figure is counted from; null while nothing counts it. */
    formulaView: text("formula_view"),
    unit: metricUnit("unit").notNull(),
    /** Null when neither more nor less is good by itself (ad spend). */
    goodDirection: metricDirection("good_direction"),
    aarrrStage: metricStage("aarrr_stage").notNull(),
    leading: boolean("leading").notNull().default(false),
    /** In the metric's unit: centavos, percent, times. */
    target: numeric("target", { precision: 14, scale: 2, mode: "number" }),
    /** Cases below which the figure is grey (§20.1); null for a plain count or sum. */
    minN: integer("min_n"),
    /** Margin and profit: row-level security shows the row to the owner and the server only (§4.5). */
    ownerOnly: boolean("owner_only").notNull().default(false),
  },
  (t) => [
    check("metric_definitions_key", sql`${t.key} ~ '^[a-z][a-z0-9_]{1,39}$'`),
    check("metric_definitions_min_n", sql`${t.minN} > 0`),
  ],
);
