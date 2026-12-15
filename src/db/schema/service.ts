/**
 * After-sales service: complaint and warranty cases, and the reviews clients
 * leave (docs/BACKEND.md §2 "Service", B-05b). The case logic with SLA and the
 * overdue flag comes with B-20; the case timeline is read from the activity
 * journal (`audit_events` of the case), so it has no table of its own.
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, smallint, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { caseStatus, caseType, reviewPlatform } from "./enums";
import { orders } from "./orders";
import { users } from "./people";
import { clients } from "./sales";

export const cases = pgTable(
  "cases",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    type: caseType("type").notNull(),
    status: caseStatus("status").notNull().default("open"),
    openedAt: instant("opened_at").notNull().defaultNow(),
    /** Answer the client by then (24 h complaint, 72 h warranty: a setting, B-20). */
    slaDueAt: instant("sla_due_at").notNull(),
    /** The person responsible. */
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "restrict" }),
    description: text("description").notNull(),
    resolution: text("resolution"),
    resolvedAt: instant("resolved_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("cases_order_idx").on(t.orderId),
    index("cases_status_sla_idx").on(t.status, t.slaDueAt),
    check("cases_sla_after_open", sql`${t.slaDueAt} > ${t.openedAt}`),
    check("cases_description", sql`length(trim(${t.description})) > 0`),
    check(
      "cases_resolved",
      sql`(${t.status} = 'resolved') = (${t.resolvedAt} is not null)
        and (${t.resolvedAt} is null or ${t.resolvedAt} >= ${t.openedAt})`,
    ),
  ],
);

/**
 * A review on Google (fed by the Business Profile sync or typed by the owner).
 * `external_id` is the platform's id, so a repeated sync adds nothing twice.
 * The author is stored masked, e.g. «Raf***».
 */
export const reviews = pgTable(
  "reviews",
  {
    id: id(),
    platform: reviewPlatform("platform").notNull().default("google"),
    externalId: text("external_id"),
    /** The order it is about, when known. */
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "restrict" }),
    rating: smallint("rating").notNull(),
    authorMasked: text("author_masked"),
    receivedAt: instant("received_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    uniqueIndex("reviews_platform_external_key").on(t.platform, t.externalId),
    index("reviews_received_idx").on(t.receivedAt),
    index("reviews_order_idx").on(t.orderId),
    check("reviews_rating", sql`${t.rating} between 1 and 5`),
  ],
);
