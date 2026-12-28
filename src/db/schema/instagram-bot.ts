/**
 * The Instagram Direct bot (docs/BACKEND.md §2 "Instagram bot", §21, C-09).
 * ManyChat runs the bot and reports every step to
 * `POST /api/webhooks/manychat`; `src/server/bot/webhook.ts` writes these
 * tables as the server.
 *
 * - `bot_conversations`: one row per ManyChat contact with what the bot
 *   collected so far. It holds personal data (Instagram name, first name,
 *   district, a photo link), so its rows are read by the owner, a manager and
 *   the server only.
 * - `bot_step_events`: the steps the contact reached, each once (contact +
 *   event + step), for the bot's funnel (`v_bot_funnel`, C-14). Facts without
 *   personal data: the app adds them, never changes or deletes them.
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { botConversationStatus, botEvent } from "./enums";
import { cities } from "./geography";
import { leads } from "./sales";

export const botConversations = pgTable(
  "bot_conversations",
  {
    id: id(),
    /** ManyChat's id of the contact. */
    manychatContactId: text("manychat_contact_id").notNull(),
    igUsername: text("ig_username"),
    firstName: text("first_name"),
    /** The city as the bot sent it; `city_id` when it is one of ours. */
    city: text("city"),
    cityId: uuid("city_id").references(() => cities.id, { onDelete: "restrict" }),
    /** District or condominium. */
    district: text("district"),
    /** The service's button text. */
    service: text("service"),
    /** Link of the photo the person sent, as ManyChat gives it; never fetched by the server. */
    photoUrl: text("photo_url"),
    status: botConversationStatus("status").notNull().default("active"),
    startedAt: instant("started_at").notNull(),
    /** The newest event taken in; an older one arriving late only fills what is missing. */
    lastEventAt: instant("last_event_at").notNull(),
    lastStep: text("last_step").notNull(),
    /** When a served city and the service were both known (`lead_qualified`). */
    qualifiedAt: instant("qualified_at"),
    /** The first tap on «Continue on WhatsApp». */
    waClickedAt: instant("wa_clicked_at"),
    /** The latest ask for a person. */
    humanRequestedAt: instant("human_requested_at"),
    /** The lead made at the WhatsApp tap or the ask for a person. */
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("bot_conversations_contact_key").on(t.manychatContactId),
    uniqueIndex("bot_conversations_lead_key").on(t.leadId),
    index("bot_conversations_started_idx").on(t.startedAt),
    check("bot_conversations_contact_format", sql`${t.manychatContactId} ~ '^[A-Za-z0-9_-]{1,64}$'`),
    check("bot_conversations_photo_https", sql`${t.photoUrl} is null or ${t.photoUrl} like 'https://%'`),
    check("bot_conversations_order", sql`${t.lastEventAt} >= ${t.startedAt}`),
    check(
      "bot_conversations_lead_made",
      sql`(${t.waClickedAt} is null and ${t.humanRequestedAt} is null) or ${t.leadId} is not null`,
    ),
  ],
);

export const botStepEvents = pgTable(
  "bot_step_events",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => botConversations.id, { onDelete: "restrict" }),
    event: botEvent("event").notNull(),
    /** Step of the flow, e.g. `city`; the event's own name when the bot sent no step. */
    step: text("step").notNull(),
    /** When it happened, by ManyChat's time when it sent one. */
    ts: instant("ts").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bot_step_events_once_key").on(t.conversationId, t.event, t.step),
    index("bot_step_events_ts_idx").on(t.ts),
    check("bot_step_events_step_format", sql`${t.step} ~ '^[a-z0-9_]{1,40}$'`),
  ],
);
