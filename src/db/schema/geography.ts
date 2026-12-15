/** Cities and expansion stages (docs/BACKEND.md §2, PLANNER_DEV stages). */
import { sql } from "drizzle-orm";
import { boolean, check, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { sprints } from "./goals";

export const cities = pgTable(
  "cities",
  {
    id: id(),
    /** Short code on order cards: BLU, BC. */
    code: text("code").notNull(),
    /** Stable name in URLs and the city tabs, e.g. `blumenau` (Phase A `CityId`). */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    launched: boolean("launched").notNull().default(false),
    launchedAt: instant("launched_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("cities_code_key").on(t.code),
    uniqueIndex("cities_slug_key").on(t.slug),
    check("cities_code_format", sql`${t.code} ~ '^[A-Z]{2,4}$'`),
    check("cities_launched_at", sql`${t.launched} or ${t.launchedAt} is null`),
  ],
);

export const stages = pgTable("stages", {
  id: id(),
  name: text("name").notNull(),
  /** The OKR set of this stage: its current sprint with its objectives (B-05b, ADR 0007). */
  okrSetId: uuid("okr_set_id").references(() => sprints.id, { onDelete: "set null" }),
  /** When the next city opens, e.g. OKR met and profit for N weeks (docs/03_screens.md). */
  launchRule: jsonb("launch_rule").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Cities of a stage (`stages.cities` in BACKEND §2), as rows so each has a foreign key. */
export const stageCities = pgTable(
  "stage_cities",
  {
    stageId: uuid("stage_id")
      .notNull()
      .references(() => stages.id, { onDelete: "cascade" }),
    cityId: uuid("city_id")
      .notNull()
      .references(() => cities.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.stageId, t.cityId] })],
);
