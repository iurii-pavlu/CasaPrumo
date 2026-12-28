/**
 * "Do AI assistants recommend us?" (C-21, C-25, docs/BACKEND.md §22): the owner's questions, the
 * answers a person saw when asking them on the phone, and those the weekly check got from the
 * assistants' APIs. Who reads and writes: migrations 0053 and 0054.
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

/** What one assistant did in a week's check. */
export interface AiWeekEngine {
  engine: string;
  model: string;
  /** Questions it was to be asked. */
  planned: number;
  answered: number;
  /** Why answers are missing (`AiEngineErrorCode`); null when none is, or the cost cap stopped it. */
  error: string | null;
}

/**
 * The automatic check of one week (C-25): one row a week, so a repeated or resumed run goes on with
 * the same budget and asks only what is still missing.
 */
export const aiVisibilityWeeks = pgTable(
  "ai_visibility_weeks",
  {
    /** The Monday of the São Paulo week. */
    weekStart: date("week_start").primaryKey(),
    /** `incomplete`: questions are missing, because of the cap (`stop_reason`) or of errors. */
    status: text("status").notNull().default("running"),
    stopReason: text("stop_reason"),
    engines: jsonb("engines").$type<AiWeekEngine[]>().notNull().default([]),
    /**
     * Millionths of a US dollar. A call's highest price is added before it is made and replaced by
     * the real one after, so a crash in between leaves too much here, never too little.
     */
    costUsdMicros: bigint("cost_usd_micros", { mode: "number" }).notNull().default(0),
    /** The cap in force at the last run. */
    capUsdMicros: bigint("cap_usd_micros", { mode: "number" }).notNull(),
    /** The alert rules already told about this week. */
    alerted: text("alerted")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    startedAt: instant("started_at").notNull(),
    finishedAt: instant("finished_at"),
  },
  (t) => [
    check("ai_visibility_weeks_monday", sql`extract(isodow from ${t.weekStart}) = 1`),
    check("ai_visibility_weeks_status", sql`${t.status} in ('running', 'complete', 'incomplete')`),
    check(
      "ai_visibility_weeks_stop",
      sql`${t.stopReason} is null or (${t.status} = 'incomplete' and ${t.stopReason} in ('cost_cap', 'cost_unexpected'))`,
    ),
    check("ai_visibility_weeks_finished", sql`(${t.status} = 'running') = (${t.finishedAt} is null)`),
    check("ai_visibility_weeks_cost", sql`least(${t.costUsdMicros}, ${t.capUsdMicros}) >= 0`),
  ],
);

/**
 * One question asked to one assistant, by a person on the phone (`checked_by`) or by the weekly
 * check (`week_start`): never both, so the two kinds stay apart. A phone check's screenshot is the `files` row with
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
    /** Who asked on the phone; null for the weekly check. */
    checkedBy: uuid("checked_by").references(() => users.id, { onDelete: "restrict" }),
    /** The week of the automatic check; null for a phone check. */
    weekStart: date("week_start").references(() => aiVisibilityWeeks.weekStart, { onDelete: "restrict" }),
    /** The model that answered, as the provider names it. */
    model: text("model"),
    /** Pages the answer cites. */
    citedUrls: text("cited_urls")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    searches: smallint("searches"),
    costUsdMicros: bigint("cost_usd_micros", { mode: "number" }),
    createdAt: createdAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("ai_visibility_runs_ran_idx").on(t.ranAt),
    index("ai_visibility_runs_prompt_idx").on(t.promptId),
    // A question is asked once a week to each assistant; an answer put away is not asked again.
    uniqueIndex("ai_visibility_runs_week_key").on(t.weekStart, t.engine, t.promptId),
    check(
      "ai_visibility_runs_position",
      sql`${t.position} is null or (${t.mentioned} and ${t.position} between 1 and 50)`,
    ),
    check("ai_visibility_runs_competitors", sql`cardinality(${t.competitors}) <= 10`),
    check("ai_visibility_runs_excerpt", sql`char_length(${t.excerpt}) <= 300`),
    check("ai_visibility_runs_source", sql`(${t.weekStart} is null) = (${t.checkedBy} is not null)`),
    check(
      "ai_visibility_runs_automatic",
      sql`(${t.weekStart} is null) = (${t.model} is null) and (${t.weekStart} is null) = (${t.costUsdMicros} is null) and (${t.weekStart} is null or ${t.engine} <> 'gemini')`,
    ),
    check("ai_visibility_runs_cited", sql`cardinality(${t.citedUrls}) <= 10`),
    check(
      "ai_visibility_runs_usage",
      sql`least(${t.inputTokens}, ${t.outputTokens}, ${t.searches}, ${t.costUsdMicros}) >= 0`,
    ),
  ],
);
