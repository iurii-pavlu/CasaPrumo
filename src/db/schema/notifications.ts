/**
 * Notification rules and the send queue (docs/BACKEND.md §2, §16.3; B-32a).
 * Services put events in `notification_outbox`, one row per person to tell;
 * the `notification_dispatch` job sends them through Telegram by the rules
 * (quiet hours, digests, urgent) and journals every send. A rule with no row
 * here uses its default from the code (`src/server/notifications/rules.ts`);
 * the owner's edits come with Settings → Уведомления (B-32b).
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { users } from "./people";

export const notificationRules = pgTable(
  "notification_rules",
  {
    id: id(),
    /** Event id as the Settings screen names it, e.g. `pixReceived`. */
    eventType: text("event_type").notNull(),
    enabled: boolean("enabled").notNull(),
    /** `owner`, or `ownerAndInstaller` (the installers of the order concerned). */
    recipients: text("recipients").notNull(),
    delivery: text("delivery").notNull(),
    /** "HH:MM" for a daily digest, a weekly slot id for a weekly one, null otherwise. */
    at: text("at"),
    urgent: boolean("urgent").notNull(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("notification_rules_event_key").on(t.eventType),
    check("notification_rules_recipients", sql`${t.recipients} in ('owner', 'ownerAndInstaller')`),
    check("notification_rules_delivery", sql`${t.delivery} in ('instant', 'hourly', 'daily', 'weekly')`),
  ],
);

export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: id(),
    eventType: text("event_type").notNull(),
    /** What the event is about (`payment`, `audit_events`…), for dedupe and the journal. */
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    /** Event, entity and person: the same key within 10 minutes is not queued again. */
    dedupeKey: text("dedupe_key").notNull(),
    /** The person to tell; their linked Telegram chat is looked up when the message goes. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** The message in each language of the app, `{ "ru": …, "pt-BR": … }`; plain text. */
    texts: jsonb("texts").notNull(),
    urgent: boolean("urgent").notNull().default(false),
    delivery: text("delivery").notNull().default("instant"),
    /** When it may go: now, the end of quiet hours, or the digest's slot. */
    dueAt: instant("due_at").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    sentAt: instant("sent_at"),
    /** `telegram` or `mock` (no bot token: written to the log only). */
    provider: text("provider"),
    /** Why it was skipped or failed: `disabled`, `no_chat`, `inactive`, or the send error's name. */
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("notification_outbox_pending_idx")
      .on(t.dueAt)
      .where(sql`${t.status} = 'pending'`),
    index("notification_outbox_dedupe_idx").on(t.dedupeKey, t.createdAt),
    check("notification_outbox_status", sql`${t.status} in ('pending', 'sent', 'skipped', 'failed')`),
    check("notification_outbox_delivery", sql`${t.delivery} in ('instant', 'hourly', 'daily', 'weekly')`),
    check("notification_outbox_texts_object", sql`jsonb_typeof(${t.texts}) = 'object'`),
    check("notification_outbox_sent", sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`),
    check("notification_outbox_attempts", sql`${t.attempts} >= 0`),
  ],
);
