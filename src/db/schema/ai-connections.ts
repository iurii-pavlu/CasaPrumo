/**
 * AI connections (docs/BACKEND.md §16.1): which model of which provider, with whose key and at what
 * price. C-25 brings the table with the rows of the weekly check of AI assistants, one per
 * assistant (`engine`); H-02 adds the chat models (`engine` null) with their daily cap and the result
 * of the last test, which of them serves each use (`ai_routes`) and what each person's questions cost
 * (`ai_usage_daily`). ADR 0017.
 *
 * The key is stored only encrypted (src/server/secrets); a screen sees its last four characters.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { aiEngine } from "./enums";
import { users } from "./people";

export const aiConnections = pgTable(
  "ai_connections",
  {
    id: id(),
    name: text("name").notNull(),
    /** Which API it speaks; the address is fixed by it, so a key goes to its own provider only. */
    type: text("type").notNull(),
    /** Whose address, for the one type several providers speak (`openai_chat`): a fixed list, no free URL. */
    provider: text("provider"),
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
    /** What the provider reads from its own cache; null: at the full price. */
    cachedInputCentsPerMtok: integer("cached_input_cents_per_mtok"),
    /** US cents per 1,000 web searches. */
    searchCentsPerK: integer("search_cents_per_k").notNull(),
    /**
     * The most a chat model may cost in one São Paulo day, in US cents: providers bill in dollars. The
     * weekly check has a cap of its own (`ai_visibility_weeks`).
     */
    dailyCapUsdCents: integer("daily_cap_usd_cents"),
    enabled: boolean("enabled").notNull().default(false),
    lastTestAt: instant("last_test_at"),
    lastTestLatencyMs: integer("last_test_latency_ms"),
    /** `AiEngineErrorCode` or `CAP_REACHED` of the last test; null when it passed. Never a provider's words. */
    lastTestError: text("last_test_error"),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("ai_connections_engine_key").on(t.engine),
    check(
      "ai_connections_type",
      sql`${t.type} in ('openai_responses', 'perplexity_agent', 'anthropic_messages', 'openai_chat')`,
    ),
    check(
      "ai_connections_provider",
      sql`(${t.type} = 'openai_chat') = (${t.provider} is not null) and (${t.provider} is null or ${t.provider} in ('moonshot', 'deepseek'))`,
    ),
    // A chat model without a cap could spend without an end.
    check(
      "ai_connections_daily_cap",
      sql`(${t.engine} is null) = (${t.dailyCapUsdCents} is not null) and (${t.dailyCapUsdCents} is null or ${t.dailyCapUsdCents} between 1 and 10000)`,
    ),
    check(
      "ai_connections_cached_price",
      sql`${t.cachedInputCentsPerMtok} is null or ${t.cachedInputCentsPerMtok} between 0 and ${t.inputCentsPerMtok}`,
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

/**
 * Which connection answers each use of the AI (docs/BACKEND.md §16.1), and which one steps in when it
 * fails or has reached its cap. No row: that use has no model.
 */
export const aiRoutes = pgTable(
  "ai_routes",
  {
    useCase: text("use_case").primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => aiConnections.id, { onDelete: "restrict" }),
    fallbackConnectionId: uuid("fallback_connection_id").references(() => aiConnections.id, {
      onDelete: "restrict",
    }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "restrict" }),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "ai_routes_use_case",
      sql`${t.useCase} in ('plannerReports', 'ownerChat', 'contractorChat', 'installerChat', 'installerFilter', 'worker')`,
    ),
    check("ai_routes_fallback", sql`${t.fallbackConnectionId} <> ${t.connectionId}`),
  ],
);

/**
 * What the chat models cost: one row per São Paulo day, person, connection and model. A call's highest
 * price is added before it is sent and replaced by the real one after, so the day's sum of a
 * connection is also what its cap is measured against (src/server/ai-gateway/budget.ts).
 */
export const aiUsageDaily = pgTable(
  "ai_usage_daily",
  {
    id: id(),
    date: date("date").notNull(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => aiConnections.id, { onDelete: "restrict" }),
    /** Null: the server's own work (reports). */
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    /** As the connection named it that day. */
    model: text("model").notNull(),
    /** Questions a person asked; one question can take several calls. */
    questions: integer("questions").notNull().default(0),
    calls: integer("calls").notNull().default(0),
    tokensIn: bigint("tokens_in", { mode: "number" }).notNull().default(0),
    tokensOut: bigint("tokens_out", { mode: "number" }).notNull().default(0),
    /** Millionths of a US dollar. */
    costUsdMicros: bigint("cost_usd_micros", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    unique("ai_usage_daily_key").on(t.date, t.connectionId, t.userId, t.model).nullsNotDistinct(),
    check(
      "ai_usage_daily_counts",
      sql`least(${t.questions}, ${t.calls}, ${t.tokensIn}, ${t.tokensOut}, ${t.costUsdMicros}) >= 0`,
    ),
  ],
);
