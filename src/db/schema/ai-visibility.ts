/**
 * "Do AI assistants recommend us?" (C-21, docs/BACKEND.md §22): the owner's questions and the
 * answers a person saw when asking them on the phone. Who reads and writes: migration 0053.
 * C-25 (the automatic check) adds what it needs to `ai_visibility_runs`: tokens, cost, error,
 * cited addresses.
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, smallint, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { aiEngine, aiPromptLang, clientChannel } from "./enums";
import { cities } from "./geography";
import { users } from "./people";

/** A question is switched off (`active`), never deleted: its answers stay. */
export const aiVisibilityPrompts = pgTable(
  "ai_visibility_prompts",
  {
    id: id(),
    text: text("text").notNull(),
    lang: aiPromptLang("lang").notNull(),
    /** The city the question is about; null for both. */
    cityId: uuid("city_id").references(() => cities.id, { onDelete: "restrict" }),
    /** What is asked for, in a word or two: «Cortineiro». */
    service: text("service").notNull(),
    segment: clientChannel("segment").notNull(),
    active: boolean("active").notNull().default(true),
    /** Order in the list. */
    position: integer("position").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("ai_visibility_prompts_text", sql`char_length(${t.text}) between 5 and 200`),
    check("ai_visibility_prompts_service", sql`char_length(${t.service}) between 1 and 40`),
  ],
);

/**
 * One question asked to one assistant. Its screenshot is the `files` row with
 * `entity_type = ai_visibility_run`. A record is never edited: a wrong one is put away
 * (`deleted_at`) and entered again.
 */
export const aiVisibilityRuns = pgTable(
  "ai_visibility_runs",
  {
    id: id(),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => aiVisibilityPrompts.id, { onDelete: "restrict" }),
    /** The question as it was asked: its wording may change later. */
    question: text("question").notNull(),
    engine: aiEngine("engine").notNull(),
    ranAt: instant("ran_at").notNull(),
    mentioned: boolean("mentioned").notNull(),
    /** Our place when the answer is a list. */
    position: smallint("position"),
    /** Companies recommended in the answer, ours left out. */
    competitors: text("competitors")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    excerpt: text("excerpt"),
    checkedBy: uuid("checked_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("ai_visibility_runs_ran_idx").on(t.ranAt),
    index("ai_visibility_runs_prompt_idx").on(t.promptId),
    check(
      "ai_visibility_runs_position",
      sql`${t.position} is null or (${t.mentioned} and ${t.position} between 1 and 50)`,
    ),
    check("ai_visibility_runs_competitors", sql`cardinality(${t.competitors}) <= 10`),
    check("ai_visibility_runs_excerpt", sql`char_length(${t.excerpt}) <= 300`),
  ],
);
