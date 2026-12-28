/**
 * AI connections (docs/BACKEND.md §16.1): which model of which provider, with whose key and at what
 * price. C-25 brings the table with the rows of the weekly check of AI assistants, one per
 * assistant (`engine`); the chat models of phase E add theirs with `engine` null, their own types
 * and what those need (address, daily cap, test result).
 *
 * The key is stored only encrypted (src/server/secrets); a screen sees its last four characters.
 */
import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./columns";
import { aiEngine } from "./enums";
import { users } from "./people";

export const aiConnections = pgTable(
  "ai_connections",
  {
    id: id(),
    name: text("name").notNull(),
    /** Which API it speaks; the address is fixed by it, so a key goes to its own provider only. */
    type: text("type").notNull(),
    /**
     * The assistant the weekly check asks through this row. Never Gemini: Google's terms forbid
     * collecting and analysing its searched answers by a program (ADR 0016).
     */
    engine: aiEngine("engine"),
    model: text("model").notNull(),
    /** `v1:…` AES-256-GCM envelope; null while no key is saved. Never returned by any API. */
    keyEnc: text("key_enc"),
    keyLast4: text("key_last4"),
    /** US cents per 1 million tokens, from the provider's price list. */
    inputCentsPerMtok: integer("input_cents_per_mtok").notNull(),
    outputCentsPerMtok: integer("output_cents_per_mtok").notNull(),
    /** US cents per 1,000 web searches. */
    searchCentsPerK: integer("search_cents_per_k").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("ai_connections_engine_key").on(t.engine),
    check(
      "ai_connections_type",
      sql`${t.type} in ('openai_responses', 'perplexity_agent', 'anthropic_messages')`,
    ),
    check(
      "ai_connections_engine",
      sql`${t.engine} is null or (${t.engine}::text, ${t.type}) in (('chatgpt', 'openai_responses'), ('perplexity', 'perplexity_agent'), ('claude', 'anthropic_messages'))`,
    ),
    check(
      "ai_connections_key",
      sql`(${t.keyEnc} is null) = (${t.keyLast4} is null) and (${t.keyEnc} is null or (${t.keyEnc} like 'v1:%' and char_length(${t.keyLast4}) = 4))`,
    ),
    check("ai_connections_enabled", sql`not ${t.enabled} or ${t.keyEnc} is not null`),
    check(
      "ai_connections_prices",
      sql`least(${t.inputCentsPerMtok}, ${t.outputCentsPerMtok}, ${t.searchCentsPerK}) >= 0`,
    ),
  ],
);
