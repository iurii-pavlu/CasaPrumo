import { sql } from "drizzle-orm";
import { timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Primary key: UUIDv7, so ids sort by creation time (docs/BACKEND.md §1).
 * PostgreSQL 17 has no built-in generator; `uuid_generate_v7()` comes from the
 * first migration (drizzle/0000_uuid_v7.sql), so raw SQL inserts get ids too.
 */
export const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`uuid_generate_v7()`);

/** `timestamptz`, stored in UTC; shown and scheduled in America/Sao_Paulo (BACKEND §1). */
export const instant = (name: string) => timestamp(name, { withTimezone: true });

export const createdAt = () => instant("created_at").notNull().defaultNow();

export const updatedAt = () =>
  instant("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
