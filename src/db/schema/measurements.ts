/**
 * Measurements of an order's jobs (C-06, docs/BACKEND.md §2 "Orders & jobs", §4.4; roadmap epic
 * C7). A set is what one person measured at one place (a window, a wall) for one job type; its
 * rows are the fields of that type's template (`measurements.templates` in `settings`). A row
 * keeps the names of its field as they were that day, so a later change of the template never
 * rewrites the record. They stay with the order's history and, through it, with the client's.
 */
import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { measurementJobType, measurementUnit } from "./enums";
import { jobs, orders } from "./orders";
import { users } from "./people";
import { files } from "./platform";

export const measurementSets = pgTable(
  "measurement_sets",
  {
    /** The phone may choose the id, so a repeated save after a lost answer finds the same set. */
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    /** The visit it was taken on; null for one typed in the office (C-10). */
    jobId: uuid("job_id"),
    jobType: measurementJobType("job_type").notNull(),
    /** Which window, wall or room, e.g. «Sala, janela 1». */
    place: text("place"),
    takenBy: uuid("taken_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** The server's clock when the set was first saved. */
    takenAt: instant("taken_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    // The job is one of the set's own order.
    foreignKey({
      name: "measurement_sets_job_fk",
      columns: [t.jobId, t.orderId],
      foreignColumns: [jobs.id, jobs.orderId],
    }).onDelete("restrict"),
    index("measurement_sets_order_idx").on(t.orderId, t.takenAt),
    index("measurement_sets_job_idx").on(t.jobId),
    check(
      "measurement_sets_place",
      sql`${t.place} is null or (length(trim(${t.place})) > 0 and length(${t.place}) <= 80)`,
    ),
  ],
);

/** One measured field of a set. */
export const measurements = pgTable(
  "measurements",
  {
    id: id(),
    setId: uuid("set_id")
      .notNull()
      .references(() => measurementSets.id, { onDelete: "restrict" }),
    /** Order of the field in the template when it was measured. */
    position: integer("position").notNull(),
    /** Code of the field in its template, e.g. `largura-do-vao`. */
    field: text("field").notNull(),
    /** The field's names when it was measured. */
    labelRu: text("label_ru").notNull(),
    labelPt: text("label_pt").notNull(),
    valueMm: integer("value_mm").notNull(),
    /** The unit it was typed in, for showing it the same way. */
    unit: measurementUnit("unit").notNull(),
    note: text("note"),
    /** The photo shown with the value (`files.entity_type = measurement`); a newer one replaces it here. */
    photoFileId: uuid("photo_file_id").references(() => files.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("measurements_set_field_key").on(t.setId, t.field),
    uniqueIndex("measurements_photo_file_key").on(t.photoFileId),
    check("measurements_position", sql`${t.position} >= 0`),
    check("measurements_field_format", sql`${t.field} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("measurements_labels", sql`length(trim(${t.labelRu})) > 0 and length(trim(${t.labelPt})) > 0`),
    // 100 m, longer than any wall; 0 is a real answer (no gap).
    check("measurements_value", sql`${t.valueMm} between 0 and 100000`),
    check(
      "measurements_note",
      sql`${t.note} is null or (length(trim(${t.note})) > 0 and length(${t.note}) <= 500)`,
    ),
  ],
);
