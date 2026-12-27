/**
 * Marketing (docs/BACKEND.md §2 "Marketing", C-01). `campaigns.code` is the
 * link to everything a campaign brings: `leads.campaign_code`,
 * `clients.campaign_code` and `metric_events.campaign_code` hold the same
 * text, also for a lead that came before its campaign was entered. So a code
 * is unique for good: the app's login may neither change a code nor delete a
 * campaign (migration 0035); an ended campaign is closed (`active = false`).
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { campaignChannel } from "./enums";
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
