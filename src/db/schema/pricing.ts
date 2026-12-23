/**
 * Price list, price steps and quotes (docs/BACKEND.md §2 "Pricing & quotes",
 * §4.2, B-04). Money is integer centavos (`*_cents`, bigint), percentages are
 * basis points (BACKEND §1). The quote engine that fills these rows is B-15.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { priceStepCode, quoteResponse, refusalReason, serviceUnit, serviceWork } from "./enums";
import { orders } from "./orders";
import { users } from "./people";
import { files } from "./platform";

const cents = (name: string) => bigint(name, { mode: "number" });

export const services = pgTable(
  "services",
  {
    id: id(),
    /** Stable code, e.g. `tv-hidden-cable`. */
    code: text("code").notNull(),
    nameRu: text("name_ru").notNull(),
    namePt: text("name_pt").notNull(),
    /** Phrase for the PT-BR client message: "para instalar <phrase>", or "lavar <phrase> com alta pressão". */
    ptPhrase: text("pt_phrase"),
    unit: serviceUnit("unit").notNull().default("piece"),
    work: serviceWork("work").notNull().default("installation"),
    basePriceCents: cents("base_price_cents").notNull(),
    b2bPriceCents: cents("b2b_price_cents").notNull(),
    estMinutes: integer("est_minutes"),
    /** Consumables estimate, used by the margin when no stock movement exists (§4.5). */
    consumablesEstCents: cents("consumables_est_cents").notNull().default(0),
    /** Offered as an upsell when the quote is below the target ticket. */
    upsell: boolean("upsell").notNull().default(false),
    /** A combo replaces the current items when picked. */
    combo: boolean("combo").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    uniqueIndex("services_code_key").on(t.code),
    check("services_code_format", sql`${t.code} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("services_base_price", sql`${t.basePriceCents} >= 0`),
    check("services_b2b_price", sql`${t.b2bPriceCents} >= 0`),
    check("services_consumables", sql`${t.consumablesEstCents} >= 0`),
    check("services_est_minutes", sql`${t.estMinutes} is null or ${t.estMinutes} > 0`),
  ],
);

/**
 * Price steps of the price test (PLANNER_DEV §1): Base, +20, +40, +60 and the
 * B2B column. Several steps can be in force at once (quotes are split across
 * them); a step's period is [active_from, active_to).
 */
export const priceSteps = pgTable(
  "price_steps",
  {
    id: id(),
    code: priceStepCode("code").notNull(),
    name: text("name").notNull(),
    /** 10000 = list price, 12000 = +20%. The B2B step uses the B2B prices at 10000. */
    multiplierBp: integer("multiplier_bp").notNull(),
    activeFrom: instant("active_from").notNull(),
    activeTo: instant("active_to"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("price_steps_code_from_key").on(t.code, t.activeFrom),
    check("price_steps_multiplier", sql`${t.multiplierBp} between 1 and 100000`),
    check("price_steps_period", sql`${t.activeTo} is null or ${t.activeTo} > ${t.activeFrom}`),
  ],
);

/**
 * A quote of an order. `total = subtotal + modifiers + travel fee` (BACKEND §4.2:
 * modifiers are computed on the items subtotal, the travel fee is added last).
 */
export const quotes = pgTable(
  "quotes",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    priceStepId: uuid("price_step_id")
      .notNull()
      .references(() => priceSteps.id, { onDelete: "restrict" }),
    /** Quote-level modifiers as chosen: high ceiling, porcelain points, urgent. */
    modifiers: jsonb("modifiers").notNull().default({}),
    subtotalCents: cents("subtotal_cents").notNull(),
    modifiersCents: cents("modifiers_cents").notNull().default(0),
    /** What brought an order with washing up to its minimum, `quote.washing` (B-50); 0 otherwise. */
    minimumTopUpCents: cents("minimum_top_up_cents").notNull().default(0),
    travelFeeCents: cents("travel_fee_cents").notNull().default(0),
    totalCents: cents("total_cents").notNull(),
    /** Total at or above the target average ticket (setting) when computed. */
    targetOk: boolean("target_ok").notNull().default(false),
    sentAt: instant("sent_at"),
    validUntil: instant("valid_until"),
    response: quoteResponse("response"),
    respondedAt: instant("responded_at"),
    refusalReason: refusalReason("refusal_reason"),
    pdfFileId: uuid("pdf_file_id").references(() => files.id, { onDelete: "restrict" }),
    /** The client message as the owner edited it (PT-BR); null sends the text made from the items (B-17). */
    clientMessage: text("client_message"),
    /** Plan the +24 h / +72 h follow-ups when the quote is sent (B-18). */
    followUp: boolean("follow_up").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("quotes_order_idx").on(t.orderId),
    index("quotes_price_step_idx").on(t.priceStepId),
    index("quotes_sent_idx").on(t.sentAt),
    check("quotes_subtotal", sql`${t.subtotalCents} >= 0`),
    check("quotes_modifiers_cents", sql`${t.modifiersCents} >= 0`),
    check("quotes_minimum_top_up", sql`${t.minimumTopUpCents} >= 0`),
    check("quotes_travel_fee", sql`${t.travelFeeCents} >= 0`),
    check(
      "quotes_total_sum",
      sql`${t.totalCents} = ${t.subtotalCents} + ${t.modifiersCents} + ${t.minimumTopUpCents} + ${t.travelFeeCents}`,
    ),
    check("quotes_modifiers_object", sql`jsonb_typeof(${t.modifiers}) = 'object'`),
    check(
      "quotes_client_message",
      sql`${t.clientMessage} is null or length(trim(${t.clientMessage})) between 1 and 1000`,
    ),
    // A sent quote has a validity (7 days by default); a draft has neither.
    check("quotes_sent_valid", sql`(${t.sentAt} is null) = (${t.validUntil} is null)`),
    check("quotes_valid_after_sent", sql`${t.validUntil} is null or ${t.validUntil} > ${t.sentAt}`),
    // An answer needs a sent quote and its time; a reason only with a refusal.
    check("quotes_response_sent", sql`${t.response} is null or ${t.sentAt} is not null`),
    check("quotes_response_time", sql`(${t.response} is null) = (${t.respondedAt} is null)`),
    check(
      "quotes_refusal_reason",
      sql`(${t.response} is not distinct from 'refused') = (${t.refusalReason} is not null)`,
    ),
  ],
);

export const quoteItems = pgTable(
  "quote_items",
  {
    id: id(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    /** Order of the lines in the quote and the PDF. */
    position: integer("position").notNull(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
    qty: integer("qty").notNull(),
    /** Price of one unit at the moment of the quote, after the price step. */
    unitPriceCents: cents("unit_price_cents").notNull(),
    modifiers: jsonb("modifiers").notNull().default({}),
    /** Room or detail after the service name, e.g. "sala". */
    note: text("note"),
    /** Overrides the service phrase in the PT-BR client message. */
    ptPhrase: text("pt_phrase"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("quote_items_quote_position_key").on(t.quoteId, t.position),
    index("quote_items_service_idx").on(t.serviceId),
    check("quote_items_position", sql`${t.position} >= 0`),
    check("quote_items_qty", sql`${t.qty} > 0`),
    check("quote_items_unit_price", sql`${t.unitPriceCents} >= 0`),
    check("quote_items_modifiers_object", sql`jsonb_typeof(${t.modifiers}) = 'object'`),
  ],
);
