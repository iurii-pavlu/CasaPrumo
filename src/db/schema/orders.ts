/**
 * Orders, their installers and jobs (docs/BACKEND.md §2 "Orders & jobs", §3,
 * §4.4, B-04). Payments, Pix charges and payouts are in money.ts (B-05a). The
 * rule that an order is `paid` only when confirmed payments cover
 * `final_amount_cents`, unless the owner overrides it (invariant 2), is a
 * deferred trigger (migration 0006); the services still check it first.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { nfseStatus, orderStatus, paymentMethod, refusalReason, reviewStatus } from "./enums";
import { cities } from "./geography";
import { users } from "./people";
import { clients, leads } from "./sales";

export const orders = pgTable(
  "orders",
  {
    id: id(),
    /** Human number shown as `#0142` (BACKEND §1); from its own sequence. */
    number: integer("number").notNull().generatedByDefaultAsIdentity(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    /** The lead the order came from, for channel, campaign and CAC (ADR 0005). */
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "restrict" }),
    cityId: uuid("city_id")
      .notNull()
      .references(() => cities.id, { onDelete: "restrict" }),
    status: orderStatus("status").notNull().default("new_lead"),
    /** Short job description as typed by the owner, e.g. «3 карниза + ТВ». */
    title: text("title").notNull(),
    /** The visit or the job, whichever is next. */
    scheduledAt: instant("scheduled_at"),
    /**
     * Distance one way from where the fuel settings measure (Blumenau city hall) to the client,
     * in metres, as the manager read it on Google Maps (B-49); null until entered. The fuel cost
     * counts the round trip (`src/lib/fuel.ts`).
     */
    travelDistanceM: integer("travel_distance_m"),
    /** Amount the client pays (the Pix charge); null until a quote is agreed. */
    finalAmountCents: bigint("final_amount_cents", { mode: "number" }),
    paymentMethod: paymentMethod("payment_method"),
    /** When the order became fully paid. */
    paidAt: instant("paid_at"),
    /**
     * Owner override of invariant 2: marked paid without confirmed payments
     * covering the amount (e.g. cash not yet recorded). Audited by the service.
     */
    paidOverrideBy: uuid("paid_override_by").references(() => users.id, { onDelete: "restrict" }),
    paidOverrideReason: text("paid_override_reason"),
    nfseStatus: nfseStatus("nfse_status").notNull().default("not_issued"),
    reviewStatus: reviewStatus("review_status").notNull().default("not_yet"),
    lostReason: refusalReason("lost_reason"),
    /**
     * Not used: the manager reads `orders`, so the margin snapshot lives in the
     * owner-only `order_margins` (B-19b). Kept empty until the owner agrees to
     * drop it (a column drop is a destructive change, CLAUDE.md).
     */
    marginSnapshot: jsonb("margin_snapshot"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    uniqueIndex("orders_number_key").on(t.number),
    index("orders_status_idx").on(t.status),
    index("orders_client_idx").on(t.clientId),
    index("orders_city_scheduled_idx").on(t.cityId, t.scheduledAt),
    index("orders_paid_idx").on(t.paidAt),
    check("orders_number_positive", sql`${t.number} > 0`),
    check("orders_final_amount", sql`${t.finalAmountCents} is null or ${t.finalAmountCents} >= 0`),
    check(
      "orders_travel_distance",
      sql`${t.travelDistanceM} is null or ${t.travelDistanceM} between 0 and 2000000`,
    ),
    // Money is owed from the finished job on, so the amount must be known.
    check(
      "orders_amount_when_billed",
      sql`${t.status} not in ('awaiting_payment', 'partially_paid', 'paid') or ${t.finalAmountCents} is not null`,
    ),
    check("orders_paid_at", sql`(${t.status} = 'paid') = (${t.paidAt} is not null)`),
    check(
      "orders_paid_override",
      sql`(${t.paidOverrideBy} is null) = (${t.paidOverrideReason} is null)
        and (${t.paidOverrideBy} is null or ${t.status} = 'paid')
        and (${t.paidOverrideReason} is null or length(trim(${t.paidOverrideReason})) > 0)`,
    ),
    check("orders_lost_reason", sql`(${t.status} = 'lost') = (${t.lostReason} is not null)`),
    check(
      "orders_margin_snapshot_object",
      sql`${t.marginSnapshot} is null or jsonb_typeof(${t.marginSnapshot}) = 'object'`,
    ),
  ],
);

/**
 * Installers on an order and their share of the installer pay. Shares of one
 * order add up to at most 10000 bp (a deferred trigger, migration 0004).
 */
export const orderInstallers = pgTable(
  "order_installers",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    shareBp: integer("share_bp").notNull().default(10000),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.userId] }),
    index("order_installers_user_idx").on(t.userId),
    check("order_installers_share_bp", sql`${t.shareBp} between 1 and 10000`),
  ],
);

/**
 * One visit of an installer for an order: Start and Finish on the phone, the
 * checklist and photo counts (BACKEND §4.4). The installer must be on the
 * order (`order_installers`).
 */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    orderId: uuid("order_id").notNull(),
    installerId: uuid("installer_id").notNull(),
    /** Planned start; the week grid of Jobs (S-11). */
    scheduledAt: instant("scheduled_at"),
    plannedMinutes: integer("planned_minutes"),
    startedAt: instant("started_at"),
    finishedAt: instant("finished_at"),
    /** Optional position at Start: `{ "lat": -26.9, "lng": -49.07, "accuracy_m": 12 }`. */
    startGeo: jsonb("start_geo"),
    /** Ticked checklist item ids, e.g. `["vacuum", "photos"]`. */
    checklist: jsonb("checklist").notNull().default([]),
    photosBefore: integer("photos_before").notNull().default(0),
    photosAfter: integer("photos_after").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    foreignKey({
      name: "jobs_order_installer_fk",
      columns: [t.orderId, t.installerId],
      foreignColumns: [orderInstallers.orderId, orderInstallers.userId],
    }).onDelete("restrict"),
    // For measurement_sets (C-06): a set's job is a job of the set's order.
    unique("jobs_id_order_key").on(t.id, t.orderId),
    index("jobs_order_idx").on(t.orderId),
    index("jobs_installer_scheduled_idx").on(t.installerId, t.scheduledAt),
    check("jobs_planned_minutes", sql`${t.plannedMinutes} is null or ${t.plannedMinutes} > 0`),
    check(
      "jobs_finished_after_start",
      sql`${t.finishedAt} is null or (${t.startedAt} is not null and ${t.finishedAt} >= ${t.startedAt})`,
    ),
    check("jobs_photos", sql`${t.photosBefore} >= 0 and ${t.photosAfter} >= 0`),
    check("jobs_checklist_array", sql`jsonb_typeof(${t.checklist}) = 'array'`),
    // CASE, so a non-number never reaches the casts.
    check(
      "jobs_start_geo",
      sql`case
        when ${t.startGeo} is null then true
        when jsonb_typeof(${t.startGeo} -> 'lat') = 'number' and jsonb_typeof(${t.startGeo} -> 'lng') = 'number'
          then (${t.startGeo} ->> 'lat')::numeric between -90 and 90
           and (${t.startGeo} ->> 'lng')::numeric between -180 and 180
        else false
      end`,
    ),
  ],
);

/**
 * The margin of a paid order (docs/BACKEND.md §4.5, B-19b): taken when the
 * order is paid and recomputed nightly while its month is open. In its own
 * table because the manager reads `orders`: row security lets only the owner
 * and the server (`system`) read or write it (migration 0020). `breakdown` is
 * the engine's `MarginBreakdown` (`src/lib/margin-engine.ts`); the money
 * columns repeat its totals for reports.
 */
export const orderMargins = pgTable(
  "order_margins",
  {
    orderId: uuid("order_id")
      .primaryKey()
      .references(() => orders.id, { onDelete: "restrict" }),
    revenueCents: bigint("revenue_cents", { mode: "number" }).notNull(),
    marginCents: bigint("margin_cents", { mode: "number" }).notNull(),
    marginBp: integer("margin_bp").notNull(),
    /** Where the revenue came from: the order's final amount or its quote's total. */
    revenueSource: text("revenue_source").notNull(),
    breakdown: jsonb("breakdown").notNull(),
    /** What wrote it last: `close` (the order was paid) or `nightly` (the recompute). */
    reason: text("reason").notNull(),
    /** The order's `paid_at` when computed: the day whose pay models and settings apply. */
    paidAt: instant("paid_at").notNull(),
    computedAt: instant("computed_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("order_margins_paid_idx").on(t.paidAt),
    check("order_margins_revenue", sql`${t.revenueCents} >= 0`),
    check("order_margins_revenue_source", sql`${t.revenueSource} in ('final_amount', 'quote')`),
    check("order_margins_reason", sql`${t.reason} in ('close', 'nightly')`),
    check("order_margins_breakdown_object", sql`jsonb_typeof(${t.breakdown}) = 'object'`),
  ],
);
