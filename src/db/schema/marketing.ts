/**
 * Marketing (docs/BACKEND.md §2 "Marketing", C-01). `campaigns.code` is the
 * link to everything a campaign brings: `leads.campaign_code`,
 * `clients.campaign_code` and `metric_events.campaign_code` hold the same
 * text, also for a lead that came before its campaign was entered. So a code
 * is unique for good: the app's login may neither change a code nor delete a
 * campaign (migration 0036); an ended campaign is closed (`active = false`).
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
 * row (migration 0037); a day entered by mistake is set to zero.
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
