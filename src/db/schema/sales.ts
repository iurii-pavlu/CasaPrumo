/**
 * Clients, leads and B2B partners (docs/BACKEND.md §2 "Clients & sales", B-04).
 * Business records are soft-deleted (`deleted_at`), except a client: marking one
 * deleted erases their personal data (LGPD, BACKEND §1, docs/LGPD.md).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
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
import { users } from "./people";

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
    /** Known for every client; null only once erased (LGPD, C-30; `clients_erased_empty`). */
    phoneE164: text("phone_e164"),
    cityId: uuid("city_id")
      .notNull()
      .references(() => cities.id, { onDelete: "restrict" }),
    district: text("district"),
    /** Building or condominium. */
    condo: text("condo"),
    address: text("address"),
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
    /**
     * Setting it IS the erasure (C-30, migration 0054): the database empties this row and every
     * row linked to it in the same transaction, for the active owner only, and there is no way back.
     */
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
    check("clients_source_detail", sql`${t.sourceDetail} is null or ${t.source} = 'ai_assistant'`),
    // A client has a phone until erased; an erased one holds nothing about the person.
    check(
      "clients_erased_empty",
      sql`case when ${t.deletedAt} is null then ${t.phoneE164} is not null
        else ${t.name} = '—' and ${t.phoneE164} is null and ${t.district} is null and ${t.condo} is null
          and ${t.address} is null and ${t.accessStatus} is null and ${t.birthDate} is null
          and ${t.notes} is null and ${t.tags} = '{}'::text[] and not ${t.marketingConsent} end`,
    ),
  ],
);

/**
 * Clients erased at their request (LGPD, C-30; docs/LGPD.md). The database adds the row in the
 * transaction that erases (trigger `clients_erase_linked`); it holds no personal data. The files are
 * outside that transaction: `file_prefixes` names the storage folders of the client's visits and
 * quotes, emptied right after it by `src/server/clients/erase-files.ts`, or later by the job
 * `client_files_erase`. The copies at the offsite backup go by the job `client_erasures_offsite`,
 * which also keeps the list of erasures outside this database (C-30b).
 */
export const clientErasures = pgTable(
  "client_erasures",
  {
    id: id(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    erasedAt: instant("erased_at").notNull(),
    /** The owner; null when it was done outside the app. */
    erasedBy: uuid("erased_by").references(() => users.id, { onDelete: "restrict" }),
    /** Storage folders to empty, e.g. `jobs/<job id>/`, `quotes/<quote id>/`. */
    filePrefixes: text("file_prefixes").array().notNull(),
    /** When every folder was found empty or emptied; null while files may be left. */
    filesErasedAt: instant("files_erased_at"),
    filesErased: integer("files_erased"),
    /**
     * When the erasure was on the list in the offsite bucket and the offsite copies of the files were
     * deleted; null while that waits, and as long as the offsite copy is off.
     */
    offsiteErasedAt: instant("offsite_erased_at"),
    offsiteFilesErased: integer("offsite_files_erased"),
  },
  (t) => [
    uniqueIndex("client_erasures_client_key").on(t.clientId),
    index("client_erasures_files_idx")
      .on(t.erasedAt)
      .where(sql`${t.filesErasedAt} is null`),
    check(
      "client_erasures_files",
      sql`(${t.filesErasedAt} is null) = (${t.filesErased} is null)
        and coalesce(${t.filesErased}, 0) >= 0`,
    ),
    check(
      "client_erasures_offsite",
      sql`(${t.offsiteErasedAt} is null) = (${t.offsiteFilesErased} is null)
        and coalesce(${t.offsiteFilesErased}, 0) >= 0`,
    ),
  ],
);

/**
 * The closed archive of an erased client (LGPD art. 7 VI, C-30c; docs/LGPD.md «Archive»): the photos of
 * their visits and the messages sent to them, kept five years for a claim. This row holds no personal
 * data. The archive itself is in the file storage, `archive/<client id>/`, sealed with
 * SECRETS_MASTER_KEY (`src/server/clients/archive-store.ts`), so no database backup holds it past its
 * day. The database checks the day: five years after the erasure, neither more nor less.
 */
export const clientArchives = pgTable(
  "client_archives",
  {
    clientId: uuid("client_id")
      .primaryKey()
      .references(() => clients.id, { onDelete: "restrict" }),
    /** The same as `clients.deleted_at` (trigger `client_archives_of_erased`). */
    erasedAt: instant("erased_at").notNull(),
    keepUntil: instant("keep_until").notNull(),
    /** Messages in the archive; null when a restore put back this row and nobody counted them. */
    messages: integer("messages"),
    /** Photos in the archive; null until all of them are there. */
    photos: integer("photos"),
    /** When nothing of the archive was left, here and offsite. Never before `keep_until`. */
    destroyedAt: instant("destroyed_at"),
  },
  (t) => [
    index("client_archives_due_idx")
      .on(t.keepUntil)
      .where(sql`${t.destroyedAt} is null`),
    check(
      "client_archives_five_years",
      sql`${t.keepUntil} = ((${t.erasedAt} at time zone 'UTC') + interval '5 years') at time zone 'UTC'`,
    ),
    check("client_archives_destroyed", sql`${t.destroyedAt} is null or ${t.destroyedAt} >= ${t.keepUntil}`),
    check(
      "client_archives_counts",
      sql`coalesce(${t.messages}, 0) >= 0 and coalesce(${t.photos}, 0) >= 0`,
    ),
  ],
);

/**
 * Who opened a closed archive, when and why. Only the function `open_client_archive` adds a row, for
 * the active owner; nobody changes or deletes one. Its id is what the owner reads the archive with,
 * for half an hour. The reason is one of a fixed list, so no name gets in here or in the journal.
 */
export const clientArchiveOpenings = pgTable(
  "client_archive_openings",
  {
    id: id(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clientArchives.clientId, { onDelete: "restrict" }),
    openedBy: uuid("opened_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    openedAt: instant("opened_at").notNull().defaultNow(),
  },
  (t) => [
    index("client_archive_openings_client_idx").on(t.clientId, t.openedAt),
    check(
      "client_archive_openings_reason",
      sql`${t.reason} in ('claim', 'payment', 'authority', 'client_request')`,
    ),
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
