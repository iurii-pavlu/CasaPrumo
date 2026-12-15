/**
 * Operations: consumables stock and tools (docs/BACKEND.md §2 "Operations",
 * PLANNER_DEV §5, B-05b). Stock on hand is the sum of an item's movements, so
 * there is one source of truth; consumables used on a job feed the margin
 * (BACKEND §4.5, B-19). Movements are history: the app role adds them but does
 * not change or delete them (migration 0008); a correction is an
 * `adjustment`.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { stockReason } from "./enums";
import { jobs } from "./orders";
import { users } from "./people";

/**
 * A consumable on the stock list. Quantities are whole units of `unit`; an item
 * that is cut (cable, rail) is counted in its smallest unit.
 */
export const inventoryItems = pgTable(
  "inventory_items",
  {
    id: id(),
    /** Stable key, e.g. `anchor-s6` (Phase A id). */
    code: text("code").notNull(),
    nameRu: text("name_ru").notNull(),
    namePt: text("name_pt").notNull(),
    unitRu: text("unit_ru").notNull(),
    unitPt: text("unit_pt").notNull(),
    /** Amber at or below this quantity. */
    minQty: integer("min_qty").notNull().default(0),
    /** Purchase cost of one unit, centavos. */
    costCents: bigint("cost_cents", { mode: "number" }).notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    uniqueIndex("inventory_items_code_key").on(t.code),
    check("inventory_items_code_format", sql`${t.code} ~ '^[a-z0-9][a-z0-9-]{1,39}$'`),
    check("inventory_items_min_qty", sql`${t.minQty} >= 0`),
    check("inventory_items_cost", sql`${t.costCents} >= 0`),
  ],
);

/** In (positive) or out (negative) of the stock. */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "restrict" }),
    qty: integer("qty").notNull(),
    reason: stockReason("reason").notNull(),
    /** The job that used it (`job_use`) or returned it. */
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "restrict" }),
    /** Who recorded it. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    /** Purchase price of one unit, for a purchase. */
    unitCostCents: bigint("unit_cost_cents", { mode: "number" }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_movements_item_idx").on(t.itemId, t.createdAt),
    index("stock_movements_job_idx").on(t.jobId),
    check("stock_movements_qty", sql`${t.qty} <> 0`),
    check(
      "stock_movements_direction",
      sql`case ${t.reason}
        when 'opening' then ${t.qty} > 0
        when 'purchase' then ${t.qty} > 0
        when 'return' then ${t.qty} > 0
        when 'job_use' then ${t.qty} < 0 and ${t.jobId} is not null
        else true
      end`,
    ),
    check(
      "stock_movements_unit_cost",
      sql`${t.unitCostCents} is null or (${t.unitCostCents} >= 0 and ${t.reason} = 'purchase')`,
    ),
  ],
);

/** A tool with its serial number. */
export const tools = pgTable(
  "tools",
  {
    id: id(),
    nameRu: text("name_ru").notNull(),
    namePt: text("name_pt").notNull(),
    serial: text("serial").notNull(),
    /** False once the tool is broken, lost or sold. */
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("tools_serial_key").on(t.serial),
    check("tools_serial", sql`length(trim(${t.serial})) > 0`),
  ],
);

/** Who holds a tool: issued, then returned. One open assignment per tool. */
export const toolAssignments = pgTable(
  "tool_assignments",
  {
    id: id(),
    toolId: uuid("tool_id")
      .notNull()
      .references(() => tools.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    issuedAt: instant("issued_at").notNull(),
    returnedAt: instant("returned_at"),
    issuedBy: uuid("issued_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("tool_assignments_open_key")
      .on(t.toolId)
      .where(sql`${t.returnedAt} is null`),
    index("tool_assignments_user_idx").on(t.userId),
    check("tool_assignments_returned", sql`${t.returnedAt} is null or ${t.returnedAt} >= ${t.issuedAt}`),
  ],
);
