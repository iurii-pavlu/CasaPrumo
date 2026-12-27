/**
 * Goals: sprints, objectives, key results, check-ins and weekly tasks
 * (docs/BACKEND.md §2 "Goals", PLANNER_DEV §5 Goals, B-05b). Scoring and
 * check-in logic come with B-28, weekly tasks with B-29.
 *
 * Texts typed by people (objective titles, KR labels, task titles) have a
 * Russian and a Portuguese column, as the panel shows both languages; at least
 * one is filled. A score is basis points of 1.0 (6400 = 0.64), confidence 1–10
 * as on the check-in sheet. The owner creates and edits them with
 * `src/server/goals/okrs.ts` (B-51b). Row-level security (migration 0051,
 * C-05): the roles that open Goals read them, only the active owner and the
 * server write them.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  smallint,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { krUnit, taskSource, taskStatus } from "./enums";
import { users } from "./people";

/** At least one of the two language columns has text. */
const someText = (ru: unknown, pt: unknown) =>
  sql`coalesce(length(trim(${ru})), 0) > 0 or coalesce(length(trim(${pt})), 0) > 0`;

/**
 * A period with its OKR set, e.g. the 60-day sales sprint of stage 0. The main
 * metric of the sprint (OMTM, BACKEND §20.2) is a key of the metric registry,
 * which comes with B-34.
 */
export const sprints = pgTable(
  "sprints",
  {
    id: id(),
    name: text("name").notNull(),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on").notNull(),
    omtmMetricKey: text("omtm_metric_key"),
    /**
     * The preparation before a sales sprint (docs/OKR.md, B-51): shown and scored like a sprint,
     * but not numbered and never counted for the launch of new cities (PLANNER_DEV §3.2).
     */
    isPreparation: boolean("is_preparation").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("sprints_starts_on_idx").on(t.startsOn),
    check("sprints_dates", sql`${t.endsOn} >= ${t.startsOn}`),
    check("sprints_name", sql`length(trim(${t.name})) > 0`),
  ],
);

export const objectives = pgTable(
  "objectives",
  {
    id: id(),
    sprintId: uuid("sprint_id")
      .notNull()
      .references(() => sprints.id, { onDelete: "restrict" }),
    /** Order on the Goals screen, from 1. */
    position: smallint("position").notNull(),
    /** Small-caps label, e.g. «Цель 1 · Заказы». */
    areaRu: text("area_ru"),
    areaPt: text("area_pt"),
    titleRu: text("title_ru"),
    titlePt: text("title_pt"),
    /** Score at the last check-in, 0–10000 bp of 1.0. */
    scoreBp: integer("score_bp"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("objectives_sprint_idx").on(t.sprintId, t.position),
    check("objectives_position", sql`${t.position} > 0`),
    check("objectives_title", someText(t.titleRu, t.titlePt)),
    check("objectives_score_bp", sql`${t.scoreBp} is null or ${t.scoreBp} between 0 and 10000`),
  ],
);

/**
 * A key result. `target_value` and `current_value` are integers in the KR's
 * unit: a count, basis points for a percent (2500 = 25%), centavos for money,
 * 0 or 1 for a yes/no result.
 */
export const keyResults = pgTable(
  "key_results",
  {
    id: id(),
    objectiveId: uuid("objective_id")
      .notNull()
      .references(() => objectives.id, { onDelete: "restrict" }),
    position: smallint("position").notNull(),
    labelRu: text("label_ru"),
    labelPt: text("label_pt"),
    unit: krUnit("unit").notNull(),
    targetValue: bigint("target_value", { mode: "number" }).notNull(),
    currentValue: bigint("current_value", { mode: "number" }).notNull().default(0),
    /**
     * Key of the metric that moves this KR automatically (BACKEND §2
     * `metric_binding`, §20.1), e.g. `paid_orders`; null = updated by check-ins.
     */
    metricBinding: text("metric_binding"),
    /**
     * «Позже»: it waits for a third party (registration, bank, city hall), so it has no score and
     * lowers nothing until the owner switches it on (docs/OKR.md, B-51).
     */
    isLater: boolean("is_later").notNull().default(false),
    scoreBp: integer("score_bp"),
    /** Confidence at the last check-in, 1–10. */
    confidence: smallint("confidence"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("key_results_objective_idx").on(t.objectiveId, t.position),
    check("key_results_position", sql`${t.position} > 0`),
    check("key_results_label", someText(t.labelRu, t.labelPt)),
    check("key_results_values", sql`${t.targetValue} >= 0 and ${t.currentValue} >= 0`),
    check(
      "key_results_boolean",
      sql`${t.unit} <> 'boolean' or (${t.targetValue} in (0, 1) and ${t.currentValue} in (0, 1))`,
    ),
    check("key_results_score_bp", sql`${t.scoreBp} is null or ${t.scoreBp} between 0 and 10000`),
    check("key_results_confidence", sql`${t.confidence} is null or ${t.confidence} between 1 and 10`),
  ],
);

/**
 * Weekly check-in of a KR: the new value, score, confidence and a comment.
 * History: the app role can add check-ins but not change or delete them
 * (migration 0008); a correction is a new check-in.
 */
export const checkins = pgTable(
  "checkins",
  {
    id: id(),
    krId: uuid("kr_id")
      .notNull()
      .references(() => keyResults.id, { onDelete: "restrict" }),
    value: bigint("value", { mode: "number" }).notNull(),
    scoreBp: integer("score_bp").notNull(),
    confidence: smallint("confidence").notNull(),
    comment: text("comment"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("checkins_kr_idx").on(t.krId, t.createdAt),
    check("checkins_value", sql`${t.value} >= 0`),
    check("checkins_score_bp", sql`${t.scoreBp} between 0 and 10000`),
    check("checkins_confidence", sql`${t.confidence} between 1 and 10`),
  ],
);

/** A task of the week for one person, usually moving a KR (Goals → tasks, B-29). */
export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    assigneeId: uuid("assignee_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    krId: uuid("kr_id").references(() => keyResults.id, { onDelete: "restrict" }),
    titleRu: text("title_ru"),
    titlePt: text("title_pt"),
    dueDate: date("due_date"),
    status: taskStatus("status").notNull().default("todo"),
    source: taskSource("source").notNull().default("manual"),
    doneAt: instant("done_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("tasks_assignee_due_idx").on(t.assigneeId, t.dueDate),
    index("tasks_kr_idx").on(t.krId),
    check("tasks_title", someText(t.titleRu, t.titlePt)),
    check("tasks_done_at", sql`(${t.status} = 'done') = (${t.doneAt} is not null)`),
  ],
);
