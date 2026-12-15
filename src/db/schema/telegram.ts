/**
 * Telegram bot settings and recipients (docs/BACKEND.md §2, §16.2; B-30).
 * The bot token is stored only encrypted (`src/server/secrets`), the screen
 * sees its last four characters. Deep-link codes are stored as SHA-256
 * hashes, never in clear, and work once.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { users } from "./people";

/** The one bot of the company: a single row (`singleton` is always true). */
export const telegramBot = pgTable(
  "telegram_bot",
  {
    id: id(),
    singleton: boolean("singleton").notNull().default(true),
    /** `v1:…` AES-256-GCM envelope (src/server/secrets); never returned by any API. */
    tokenEnc: text("token_enc").notNull(),
    tokenLast4: text("token_last4").notNull(),
    /** From `getMe` on the last test; the deep links need it. */
    botUsername: text("bot_username"),
    /** not_tested after every new token; ok / error after "Test connection". */
    status: text("status").notNull().default("not_tested"),
    lastTestAt: instant("last_test_at"),
    lastErrorCode: text("last_error_code"),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("telegram_bot_singleton_key").on(t.singleton),
    check("telegram_bot_singleton_true", sql`${t.singleton}`),
    check("telegram_bot_status", sql`${t.status} in ('not_tested', 'ok', 'error')`),
    check("telegram_bot_token_last4", sql`char_length(${t.tokenLast4}) = 4`),
    check("telegram_bot_token_enc_format", sql`${t.tokenEnc} like 'v1:%'`),
  ],
);

/**
 * Chats that receive notifications: a person's private chat or the team's
 * group. Unlinking keeps the row (`unlinked_at`), so the history stays.
 */
export const telegramRecipients = pgTable(
  "telegram_recipients",
  {
    id: id(),
    kind: text("kind").notNull(),
    /** The person for `user`; null for `group`. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    /** Telegram chat ids fit in 52 bits; groups are negative. */
    chatId: bigint("chat_id", { mode: "number" }).notNull(),
    /** Group title, or the person's Telegram @username when known. */
    title: text("title"),
    linkedAt: instant("linked_at").notNull().defaultNow(),
    unlinkedAt: instant("unlinked_at"),
    unlinkedBy: uuid("unlinked_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [
    check("telegram_recipients_kind", sql`${t.kind} in ('user', 'group')`),
    check("telegram_recipients_user_for_kind", sql`(${t.kind} = 'user') = (${t.userId} is not null)`),
    // One active chat per person, and a chat belongs to one active recipient.
    uniqueIndex("telegram_recipients_active_user_key")
      .on(t.userId)
      .where(sql`${t.unlinkedAt} is null and ${t.userId} is not null`),
    uniqueIndex("telegram_recipients_active_chat_key")
      .on(t.chatId)
      .where(sql`${t.unlinkedAt} is null`),
  ],
);

/** One-time deep-link codes `https://t.me/<bot>?start=<code>` (or `startgroup` for the team chat). */
export const telegramLinks = pgTable(
  "telegram_links",
  {
    id: id(),
    kind: text("kind").notNull(),
    /** Who is being linked (`user`); null for the group link. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    /** SHA-256 hex of the code; the code itself is shown once and not stored. */
    codeHash: text("code_hash").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    expiresAt: instant("expires_at").notNull(),
    usedAt: instant("used_at"),
    recipientId: uuid("recipient_id").references(() => telegramRecipients.id, { onDelete: "restrict" }),
  },
  (t) => [
    uniqueIndex("telegram_links_code_hash_key").on(t.codeHash),
    index("telegram_links_user_idx").on(t.userId),
    check("telegram_links_kind", sql`${t.kind} in ('user', 'group')`),
    check("telegram_links_user_for_kind", sql`(${t.kind} = 'user') = (${t.userId} is not null)`),
    check("telegram_links_code_hash_format", sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
    check("telegram_links_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
    check("telegram_links_used", sql`(${t.usedAt} is null) = (${t.recipientId} is null)`),
  ],
);
