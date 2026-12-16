/**
 * WhatsApp messaging without sending anything automatically (docs/BACKEND.md
 * §2 "Messaging", §4.3, §4.4, B-05b): PT-BR templates, the queue of prepared
 * wa.me chats the owner opens and marks as sent, quote follow-ups and review
 * requests. The services come with B-17 (quote message), B-18 (follow-ups),
 * B-26 (review request) and B-35 (templates and mailing queue).
 *
 * Invariant 5 (marketing only to clients with consent) is checked by the
 * service that fills the queue (B-35); `message_queue.kind` records which rule
 * a message was prepared under.
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import {
  followUpKind,
  followUpStatus,
  messageKind,
  messageStatus,
  reviewRequestStatus,
  userLocale,
} from "./enums";
import { orders } from "./orders";
import { users } from "./people";
import { quotes } from "./pricing";
import { clients } from "./sales";
import { reviews } from "./service";

/**
 * A message template, e.g. `REVISAO`. Client-facing bodies are PT-BR
 * (`lang`), with `{nome}`-style variables listed in `variables`.
 */
export const messageTemplates = pgTable(
  "message_templates",
  {
    id: id(),
    /** Short code shown on chips and in the log, e.g. `ANIV`. */
    code: text("code").notNull(),
    lang: userLocale("lang").notNull().default("pt-BR"),
    kind: messageKind("kind").notNull(),
    nameRu: text("name_ru").notNull(),
    namePt: text("name_pt").notNull(),
    /** When the owner uses it. */
    purposeRu: text("purpose_ru"),
    purposePt: text("purpose_pt"),
    body: text("body").notNull(),
    /** Variable names used in the body, without braces: `{nome,promo}`. */
    variables: text("variables")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Value of `{promo}`, when the body has an offer. */
    promo: text("promo"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    uniqueIndex("message_templates_code_lang_key").on(t.code, t.lang),
    check("message_templates_code_format", sql`${t.code} ~ '^[A-Z0-9_]{2,20}$'`),
    check("message_templates_body", sql`length(trim(${t.body})) > 0`),
  ],
);

/**
 * A prepared chat: the rendered text and its wa.me link. Nothing is sent by
 * the app; the owner opens the chat, sends in WhatsApp and marks it.
 */
export const messageQueue = pgTable(
  "message_queue",
  {
    id: id(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    /** Null for a message typed without a template. */
    templateId: uuid("template_id").references(() => messageTemplates.id, { onDelete: "restrict" }),
    /** The order a service message is about. */
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    /** The quote this message sends to the client (B-17b): the chat a repeat send opens again. */
    quoteId: uuid("quote_id").references(() => quotes.id, { onDelete: "restrict" }),
    kind: messageKind("kind").notNull(),
    renderedText: text("rendered_text").notNull(),
    waLink: text("wa_link").notNull(),
    status: messageStatus("status").notNull().default("prepared"),
    /** Mailing campaign, e.g. `REVISAO` on 04/12. */
    campaign: text("campaign"),
    openedAt: instant("opened_at"),
    sentMarkedAt: instant("sent_marked_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("message_queue_client_idx").on(t.clientId),
    index("message_queue_status_idx").on(t.status, t.createdAt),
    index("message_queue_campaign_idx").on(t.campaign),
    index("message_queue_quote_idx").on(t.quoteId),
    check("message_queue_wa_link", sql`${t.waLink} like 'https://wa.me/%'`),
    check("message_queue_text", sql`length(trim(${t.renderedText})) > 0`),
    check(
      "message_queue_status_times",
      sql`(${t.status} = 'prepared' or ${t.openedAt} is not null)
        and ((${t.status} = 'sent_marked') = (${t.sentMarkedAt} is not null))`,
    ),
  ],
);

/**
 * Follow-up of a sent quote: `/retorno` at +24 h, `/ultimo` at +72 h, inside
 * working hours (BACKEND §4.3, B-18). One of each kind per quote; cancelled
 * when the client answers.
 */
export const followUps = pgTable(
  "follow_ups",
  {
    id: id(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "restrict" }),
    kind: followUpKind("kind").notNull(),
    dueAt: instant("due_at").notNull(),
    status: followUpStatus("status").notNull().default("pending"),
    /** The prepared chat, once the owner taps it. */
    messageId: uuid("message_id").references(() => messageQueue.id, { onDelete: "restrict" }),
    sentMarkedAt: instant("sent_marked_at"),
    cancelledAt: instant("cancelled_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("follow_ups_quote_kind_key").on(t.quoteId, t.kind),
    index("follow_ups_due_idx").on(t.status, t.dueAt),
    check("follow_ups_sent", sql`(${t.status} = 'sent_marked') = (${t.sentMarkedAt} is not null)`),
    check("follow_ups_cancelled", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
  ],
);

/**
 * Review request after payment: queued for +2 h (a setting), sent from the
 * owner's or installer's phone, received when the review arrives (BACKEND
 * §4.4, B-26). One per order.
 */
export const reviewRequests = pgTable(
  "review_requests",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    dueAt: instant("due_at").notNull(),
    status: reviewRequestStatus("status").notNull().default("queued"),
    messageId: uuid("message_id").references(() => messageQueue.id, { onDelete: "restrict" }),
    sentAt: instant("sent_at"),
    reviewReceivedAt: instant("review_received_at"),
    reviewId: uuid("review_id").references(() => reviews.id, { onDelete: "restrict" }),
    /** Stars of the review that came back. */
    rating: smallint("rating"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("review_requests_order_key").on(t.orderId),
    index("review_requests_due_idx").on(t.status, t.dueAt),
    check("review_requests_sent", sql`(${t.status} in ('sent', 'received')) = (${t.sentAt} is not null)`),
    check(
      "review_requests_received",
      sql`(${t.status} = 'received') = (${t.reviewReceivedAt} is not null)
        and (${t.rating} is null or ${t.status} = 'received')
        and (${t.reviewId} is null or ${t.status} = 'received')`,
    ),
    check("review_requests_rating", sql`${t.rating} is null or ${t.rating} between 1 and 5`),
  ],
);
