/**
 * Server health (docs/BACKEND.md §19, B-44a): what the `server_metrics_collect`
 * job reads every minute on the server, kept 30 days at one row a minute and
 * one year as hourly averages (`server_metrics_rollup`). Whole numbers only:
 * a load average is kept ×100 (0,42 → 42), sizes in MiB, ages in seconds or
 * minutes. A value the server could not read is null.
 */
import { sql } from "drizzle-orm";
import { bigint, check, integer, pgTable, primaryKey, smallint, text } from "drizzle-orm/pg-core";
import { instant } from "./columns";

export const serverMetrics = pgTable(
  "server_metrics",
  {
    /** `minute` (raw, 30 days) or `hour` (averages, 1 year). */
    resolution: text("resolution").notNull(),
    /** Start of the minute or the hour. */
    ts: instant("ts").notNull(),
    /** How many minutes an hourly row averages; 1 for a minute row. */
    samples: integer("samples").notNull().default(1),
    load1X100: integer("load1_x100"),
    load5X100: integer("load5_x100"),
    load15X100: integer("load15_x100"),
    cores: smallint("cores"),
    memUsedMib: integer("mem_used_mib"),
    memTotalMib: integer("mem_total_mib"),
    swapUsedMib: integer("swap_used_mib"),
    swapTotalMib: integer("swap_total_mib"),
    /** The disk the server's containers are on (Docker's data root). */
    diskUsedMib: bigint("disk_used_mib", { mode: "number" }),
    diskTotalMib: bigint("disk_total_mib", { mode: "number" }),
    uptimeSeconds: bigint("uptime_seconds", { mode: "number" }),
    dbSizeMib: integer("db_size_mib"),
    dbConnections: integer("db_connections"),
    /** Background jobs waiting to start (pg-boss `created` and `retry` that are due). */
    queueBacklog: integer("queue_backlog"),
    /** Minutes since the last WAL segment reached the backup (BACKEND §9). */
    walLagMinutes: integer("wal_lag_minutes"),
    /** Minutes since the last full backup finished well. */
    backupAgeMinutes: integer("backup_age_minutes"),
  },
  (t) => [
    primaryKey({ columns: [t.resolution, t.ts] }),
    check("server_metrics_resolution", sql`${t.resolution} in ('minute', 'hour')`),
    check("server_metrics_samples", sql`${t.samples} >= 1`),
  ],
);
