/**
 * Marketing (docs/BACKEND.md §2 "Marketing", C-01). `campaigns.code` is the
 * link to everything a campaign brings: `leads.campaign_code`,
 * `clients.campaign_code` and `metric_events.campaign_code` hold the same
 * text, also for a lead that came before its campaign was entered. So a code
 * is unique for good: the app's login may neither change a code nor delete a
 * campaign (migration 0045); an ended campaign is closed (`active = false`).
 *
 * `ad_spend_daily` (C-04) is what each campaign cost on each day, typed or
 * imported from a CSV. It feeds the marketing figures only and is never a
 * ledger row: the card charge of Meta or Google is the ledger expense (§4.2),
 * so the P&L counts the money once.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { adSpendSource, campaignChannel } from "./enums";
import { cities } from "./geography";
import { users } from "./people";

export const campaigns = pgTable(
  "campaigns",
  {
    id: id(),
    /**
     * As in the brackets of the wa.me text, e.g. `IG03`. Narrower than
     * `leads.campaign_code`: only what the lead form finds in a pasted text
     * (`parseWaText`), 2–5 letters and up to 3 digits.
     */
    code: text("code").notNull(),
    name: text("name").notNull(),
    channel: campaignChannel("channel").notNull(),
    /** The city the ad is shown in; null for every city. */
    cityId: uuid("city_id").references(() => cities.id, { onDelete: "restrict" }),
    /** The ads contractor who runs it; null when the owner does. */
    contractorId: uuid("contractor_id").references(() => users.id, { onDelete: "restrict" }),
    active: boolean("active").notNull().default(true),
    closedAt: instant("closed_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("campaigns_code_key").on(t.code),
    index("campaigns_contractor_idx").on(t.contractorId),
    check("campaigns_code_format", sql`${t.code} ~ '^[A-Z]{2,5}[0-9]{0,3}$'`),
    check("campaigns_name_length", sql`char_length(${t.name}) between 1 and 80`),
    check("campaigns_closed", sql`${t.active} = (${t.closedAt} is null)`),
  ],
);

/**
 * One row per campaign and day (C-04): a day typed or imported again replaces
 * the row, so no spend is ever counted twice. The app's login cannot delete a
 * row (migration 0046); a day entered by mistake is set to zero.
 */
export const adSpendDaily = pgTable(
  "ad_spend_daily",
  {
    id: id(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "restrict" }),
    /** The day as the ad account counts it. */
    date: date("date").notNull(),
    spendCents: bigint("spend_cents", { mode: "number" }).notNull(),
    /** Null: not known (a day typed with its spend only). */
    impressions: integer("impressions"),
    clicks: integer("clicks"),
    /** WhatsApp or Direct conversations the ad started, as the platform counts them. */
    conversations: integer("conversations"),
    source: adSpendSource("source").notNull(),
    /** Goes up with every change: a form opened before the change is refused. */
    version: integer("version").notNull().default(1),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("ad_spend_daily_campaign_date_key").on(t.campaignId, t.date),
    check("ad_spend_daily_spend", sql`${t.spendCents} between 0 and 10000000`),
    check("ad_spend_daily_impressions", sql`${t.impressions} >= 0`),
    check("ad_spend_daily_clicks", sql`${t.clicks} >= 0`),
    check("ad_spend_daily_conversations", sql`${t.conversations} >= 0`),
    check("ad_spend_daily_version", sql`${t.version} > 0`),
  ],
);

/**
 * Which columns of an ad platform's CSV hold what (C-04), remembered from the
 * last import so they are matched once: `{ campaign, day, spend, … }` → the
 * header as the file has it, null for a column the file does not have.
 */
export const adCsvColumns = pgTable("ad_csv_columns", {
  channel: campaignChannel("channel").primaryKey(),
  columns: jsonb("columns").$type<Record<string, string | null>>().notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
  updatedAt: updatedAt(),
});

/**
 * The campaigns an ad platform reported (C-20) and the campaign of the panel
 * each one's spend goes to. The link comes from the panel's code in the name
 * on the platform and stays when the code is later taken out of the name.
 */
export const adPlatformCampaigns = pgTable(
  "ad_platform_campaigns",
  {
    id: id(),
    channel: campaignChannel("channel").notNull(),
    /** The campaign's id on the platform. */
    externalId: text("external_id").notNull(),
    /** Its name there, as last read. */
    name: text("name").notNull(),
    /** Null: no code of the panel in the name, so its spend is in no figure. */
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "restrict" }),
    /** Spend over the days of the last read that had it, and the last of them with spend. */
    recentSpendCents: bigint("recent_spend_cents", { mode: "number" }).notNull(),
    lastSpendDay: date("last_spend_day"),
    lastSeenAt: instant("last_seen_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("ad_platform_campaigns_external_key").on(t.channel, t.externalId),
    index("ad_platform_campaigns_campaign_idx").on(t.campaignId),
    check("ad_platform_campaigns_external_id", sql`${t.externalId} ~ '^[0-9]{1,30}$'`),
    check("ad_platform_campaigns_name", sql`char_length(${t.name}) <= 400`),
    check("ad_platform_campaigns_spend", sql`${t.recentSpendCents} >= 0`),
  ],
);

/** How the automatic read of each platform stands (C-20): one row a platform, written by the job alone. */
export const adPlatformSync = pgTable(
  "ad_platform_sync",
  {
    channel: campaignChannel("channel").primaryKey(),
    /** The last whole read, and the last day it covered. */
    lastOkAt: instant("last_ok_at"),
    coveredThrough: date("covered_through"),
    /** Campaign-days that read left as they were, because their figures could not be used. */
    leftOut: integer("left_out").notNull().default(0),
    /** Campaign-days kept because a campaign that spent on them is no longer in the platform's answer. */
    goneDays: integer("gone_days").notNull().default(0),
    /** The account's own total against the panel: what the panel lacks, and what it holds too much. */
    missingCents: bigint("missing_cents", { mode: "number" }).notNull().default(0),
    missingDays: integer("missing_days").notNull().default(0),
    extraCents: bigint("extra_cents", { mode: "number" }).notNull().default(0),
    extraDays: integer("extra_days").notNull().default(0),
    /** Set while the reads fail, empty again after a good one. Our own code, never the platform's words. */
    errorCode: text("error_code"),
    errorAt: instant("error_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("ad_platform_sync_ok", sql`(${t.lastOkAt} is null) = (${t.coveredThrough} is null)`),
    check("ad_platform_sync_error", sql`(${t.errorCode} is null) = (${t.errorAt} is null)`),
    check(
      "ad_platform_sync_counts",
      sql`least(${t.leftOut}, ${t.goneDays}, ${t.missingCents}, ${t.missingDays}, ${t.extraCents}, ${t.extraDays}) >= 0`,
    ),
  ],
);

/**
 * The site's visits, one row per day as Google Analytics counts it (C-24):
 * totals only, nothing about a visitor. Null = not known, never zero. The
 * assistants' part (docs/BACKEND.md §22.2) is in the first two figures too;
 * `v_web_traffic_daily` takes it apart. Written by the job alone.
 */
export const webTrafficDaily = pgTable(
  "web_traffic_daily",
  {
    /** The day in the property's time zone, which has to be São Paulo's. */
    date: date("date").primaryKey(),
    sessions: integer("sessions").notNull(),
    /** Presses of the site's WhatsApp button; null before the first one was ever seen. */
    whatsappClicks: integer("whatsapp_clicks"),
    aiSessions: integer("ai_sessions"),
    aiWhatsappClicks: integer("ai_whatsapp_clicks"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "web_traffic_daily_counts",
      sql`least(${t.sessions}, ${t.whatsappClicks}, ${t.aiSessions}, ${t.aiWhatsappClicks}) >= 0`,
    ),
    check(
      "web_traffic_daily_ai_part",
      sql`${t.aiSessions} <= ${t.sessions} and ${t.aiWhatsappClicks} <= ${t.whatsappClicks}`,
    ),
    check(
      "web_traffic_daily_ai_known",
      sql`(${t.aiWhatsappClicks} is null) = (${t.aiSessions} is null or ${t.whatsappClicks} is null)`,
    ),
  ],
);

/** How the read of the site's visits stands (C-24): one row, written by the job alone. */
export const webTrafficSync = pgTable(
  "web_traffic_sync",
  {
    /** Always 1: one row. */
    id: smallint("id").primaryKey().default(1),
    /** The last whole read, and the last day it covered. */
    lastOkAt: instant("last_ok_at"),
    coveredThrough: date("covered_through"),
    /** Days that read left as they were, because Google kept their figures back. */
    leftOut: integer("left_out").notNull().default(0),
    /** Set while the reads fail, empty again after a good one. Our own code, never Google's words. */
    errorCode: text("error_code"),
    errorAt: instant("error_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("web_traffic_sync_one_row", sql`${t.id} = 1`),
    check("web_traffic_sync_ok", sql`(${t.lastOkAt} is null) = (${t.coveredThrough} is null)`),
    check("web_traffic_sync_error", sql`(${t.errorCode} is null) = (${t.errorAt} is null)`),
    check("web_traffic_sync_left_out", sql`${t.leftOut} >= 0`),
  ],
);
