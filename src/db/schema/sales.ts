/**
 * Clients, leads and B2B partners (docs/BACKEND.md §2 "Clients & sales", B-04).
 * Business records are soft-deleted (`deleted_at`); hard delete only through
 * the LGPD erasure procedure (BACKEND §1).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import {
  accessStatus,
  clientChannel,
  consentSource,
  leadSource,
  leadStatus,
  partnerStatus,
  partnerType,
} from "./enums";
import { cities } from "./geography";

/** E.164 phone, e.g. +5547999990000. Same rule as `users.phone_e164`. */
const e164 = "^\\+[1-9][0-9]{7,14}$";

/** Campaign code from the prefilled wa.me text, e.g. `IG03` in "(IG03)" (BACKEND §4.1). */
const campaignCodeFormat = "^[A-Z0-9]{2,12}$";

export const partners = pgTable(
  "partners",
  {
    id: id(),
    name: text("name").notNull(),
    type: partnerType("type").notNull(),
    status: partnerStatus("status").notNull().default("prospect"),
    cityId: uuid("city_id").references(() => cities.id, { onDelete: "restrict" }),
    contactName: text("contact_name"),
    phoneE164: text("phone_e164"),
    /**
     * Commission on a partner order in basis points (1000 = 10%). Accrual and
     * payout come with B-42; changing terms is owner-only and audited.
     */
    commissionBp: integer("commission_bp").notNull().default(0),
    /**
     * The partner's clients get the B2B column of the price list
     * (`partners.price_list_id` in BACKEND §2: there is one price list, so a
     * flag; ADR 0005).
     */
    b2bPrices: boolean("b2b_prices").notNull().default(false),
    /** Day the terms were agreed; null for a prospect without a contract. */
    contractSince: date("contract_since"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("partners_status_idx").on(t.status),
    check("partners_commission_bp_range", sql`${t.commissionBp} between 0 and 10000`),
    check("partners_phone_e164_format", sql`${t.phoneE164} is null or ${t.phoneE164} ~ '${sql.raw(e164)}'`),
  ],
);

export const clients = pgTable(
  "clients",
  {
    id: id(),
    /** As the client is known: first name, or the company name for B2B. */
    name: text("name").notNull(),
    phoneE164: text("phone_e164").notNull(),
    cityId: uuid("city_id")
      .notNull()
      .references(() => cities.id, { onDelete: "restrict" }),
    district: text("district"),
    /** Building or condominium. */
    condo: text("condo"),
    /** Street and number. */
    address: text("address"),
    /**
     * The point on the map (MAP-1), set by the office; null until then. Erased with the client by
     * the trigger `clients_erase_point` (migration 0054).
     */
    placeLat: doublePrecision("place_lat"),
    placeLng: doublePrecision("place_lng"),
    accessStatus: accessStatus("access_status"),
    source: leadSource("source").notNull().default("other"),
    /** For `ai_assistant`: chatgpt, gemini, perplexity, copilot, siri, other (BACKEND §22). */
    sourceDetail: text("source_detail"),
    campaignCode: text("campaign_code"),
    channel: clientChannel("channel").notNull().default("B2C"),
    partnerId: uuid("partner_id").references(() => partners.id, { onDelete: "restrict" }),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    birthDate: date("birth_date"),
    /** Invariant 5: marketing messages only with consent; when and how it was given is kept. */
    marketingConsent: boolean("marketing_consent").notNull().default(false),
    consentAt: instant("consent_at"),
    consentSource: consentSource("consent_source"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    // BACKEND §2: phone_e164 unique; lead intake dedupes by it (§4.1).
    uniqueIndex("clients_phone_e164_key").on(t.phoneE164),
    index("clients_city_idx").on(t.cityId),
    index("clients_partner_idx").on(t.partnerId),
    check("clients_phone_e164_format", sql`${t.phoneE164} ~ '${sql.raw(e164)}'`),
    check(
      "clients_campaign_code_format",
      sql`${t.campaignCode} is null or ${t.campaignCode} ~ '${sql.raw(campaignCodeFormat)}'`,
    ),
    check(
      "clients_consent_recorded",
      sql`${t.marketingConsent} = (${t.consentAt} is not null and ${t.consentSource} is not null)`,
    ),
    check(
      "clients_place_point",
      sql`(${t.placeLat} is null) = (${t.placeLng} is null)
        and (${t.placeLat} is null or (${t.placeLat} between -90 and 90 and ${t.placeLng} between -180 and 180))`,
    ),
    check("clients_source_detail", sql`${t.sourceDetail} is null or ${t.source} = 'ai_assistant'`),
  ],
);

export const leads = pgTable(
  "leads",
  {
    id: id(),
    /**
     * Null only for a lead of the Instagram Direct bot (C-09): the bot knows no phone, so there is
     * no client until the person writes in WhatsApp and the lead is linked (C-14).
     */
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "restrict" }),
    source: leadSource("source").notNull(),
    campaignCode: text("campaign_code"),
    /** utm_source, utm_medium, utm_campaign… as received. */
    utm: jsonb("utm").notNull().default({}),
    firstMessageAt: instant("first_message_at").notNull().defaultNow(),
    status: leadStatus("status").notNull().default("open"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("leads_client_idx").on(t.clientId),
    index("leads_first_message_idx").on(t.firstMessageAt),
    index("leads_campaign_idx").on(t.campaignCode),
    check(
      "leads_campaign_code_format",
      sql`${t.campaignCode} is null or ${t.campaignCode} ~ '${sql.raw(campaignCodeFormat)}'`,
    ),
    check("leads_client_known", sql`${t.clientId} is not null or ${t.source} = 'instagram_dm'`),
    check("leads_utm_object", sql`jsonb_typeof(${t.utm}) = 'object'`),
  ],
);
