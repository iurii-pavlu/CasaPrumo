/**
 * Server health on the server (docs/BACKEND.md §19, B-44a): one row a minute
 * in `server_metrics` with the host's numbers and the database's own (size,
 * connections, background jobs waiting, WAL lag and the last backup's age),
 * the hourly rollup that keeps a year of history in a small table, and the
 * owner's alerts when the server runs short of disk, memory or processor.
 *
 * The worker runs these as the server (`system` row scope). Alerts go through
 * the notification queue (B-32a, event `serverHealth`, urgent, owner only):
 * once when a problem starts and again every 6 hours while it lasts. WAL lag
 * and a late backup have their own alerts already (B-36, `backupFailed`), so
 * here they are only kept for the screen.
 */
import { and, desc, eq, gt, gte, lt, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import { JOBS_SCHEMA } from "@/server/jobs/types";
import type { HostReading } from "./host";

/** BACKEND §19 alert thresholds. */
export const SERVER_ALERTS = {
  /** Disk free below this share of the disk. */
  diskFreeMinPercent: 15,
  /** Memory used above this share… */
  memoryMaxPercent: 90,
  /** …for this many minutes in a row. */
  memoryMinutes: 10,
  /** The 1-minute load above this many times the cores… */
  loadMaxPerCore: 1.5,
  /** …for this many minutes in a row. */
  loadMinutes: 15,
  /** While a problem lasts, the owner is told again after this long. */
  repeatHours: 6,
} as const;

/** BACKEND §19: 30 days of minute rows, one year of hourly averages. */
export const RETENTION = { minuteDays: 30, hourDays: 365 } as const;

export type ServerMetricsRow = typeof schema.serverMetrics.$inferSelect;
export type AlertKind = "disk" | "memory" | "load";

const MINUTE = 60_000;
const startOfMinute = (at: Date) => new Date(Math.floor(at.getTime() / MINUTE) * MINUTE);
const startOfHour = (at: Date) => new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000);
const minutesSince = (at: Date | null | undefined, now: Date) =>
  at ? Math.max(0, Math.floor((now.getTime() - at.getTime()) / MINUTE)) : null;

/** The database's own numbers; a value that cannot be read is null. */
export async function readDatabase(db: DbExecutor, now: Date) {
  // Each read in a savepoint of its own: one the login may not run must not abort the rest.
  const one = async <T>(query: ReturnType<typeof sql>): Promise<T | null> => {
    try {
      const { rows } = await db.transaction((tx) => tx.execute<{ v: T }>(query));
      return rows[0]?.v ?? null;
    } catch {
      return null;
    }
  };
  const dbSizeMib = await one<number>(sql`select (pg_database_size(current_database()) / 1048576)::int as v`);
  const dbConnections = await one<number>(
    sql`select count(*)::int as v from pg_stat_activity where datname = current_database()`,
  );
  const queueBacklog = await one<number>(
    sql`select count(*)::int as v from ${sql.identifier(JOBS_SCHEMA)}.job
        where state in ('created', 'retry') and start_after <= now()`,
  );
  const lastOf = async (kind: "wal" | "full") => {
    const [row] = await db
      .select({ at: schema.backupRuns.finishedAt })
      .from(schema.backupRuns)
      .where(and(eq(schema.backupRuns.kind, kind), eq(schema.backupRuns.status, "ok")))
      .orderBy(desc(schema.backupRuns.finishedAt))
      .limit(1);
    return row?.at ?? null;
  };
  return {
    dbSizeMib,
    dbConnections,
    queueBacklog,
    walLagMinutes: minutesSince(await lastOf("wal"), now),
    backupAgeMinutes: minutesSince(await lastOf("full"), now),
  };
}

/** Stores this minute's row (a repeat of the same minute replaces it: the job may run twice). */
export async function storeMinute(
  db: DbExecutor,
  host: HostReading,
  database: Awaited<ReturnType<typeof readDatabase>>,
  now: Date,
): Promise<ServerMetricsRow> {
  const values = { resolution: "minute", ts: startOfMinute(now), samples: 1, ...host, ...database };
  const [row] = await db
    .insert(schema.serverMetrics)
    .values(values)
    .onConflictDoUpdate({
      target: [schema.serverMetrics.resolution, schema.serverMetrics.ts],
      set: { ...host, ...database },
    })
    .returning();
  return row;
}

/** Share used, in percent; null when either number is missing. */
export function usedPercent(used: number | null, total: number | null): number | null {
  return used === null || total === null || total <= 0 ? null : (used * 100) / total;
}

/**
 * The problems the newest rows show, newest first in `rows` (minute rows): the
 * disk now, memory and load for the whole window of minutes in a row.
 */
export function problemsOf(rows: readonly ServerMetricsRow[]): AlertKind[] {
  const [now] = rows;
  if (!now) return [];
  const found: AlertKind[] = [];
  const disk = usedPercent(now.diskUsedMib, now.diskTotalMib);
  if (disk !== null && 100 - disk < SERVER_ALERTS.diskFreeMinPercent) found.push("disk");

  const window = (minutes: number) => {
    const list = rows.slice(0, minutes);
    // Every minute of the window must be there, one after the other.
    if (list.length < minutes) return null;
    const span = list[0].ts.getTime() - list[minutes - 1].ts.getTime();
    return span === (minutes - 1) * MINUTE ? list : null;
  };
  const memory = window(SERVER_ALERTS.memoryMinutes);
  if (
    memory?.every((r) => {
      const used = usedPercent(r.memUsedMib, r.memTotalMib);
      return used !== null && used > SERVER_ALERTS.memoryMaxPercent;
    })
  )
    found.push("memory");
  const load = window(SERVER_ALERTS.loadMinutes);
  if (
    load?.every(
      (r) =>
        r.load1X100 !== null &&
        r.cores !== null &&
        r.load1X100 > SERVER_ALERTS.loadMaxPerCore * 100 * r.cores,
    )
  )
    found.push("load");
  return found;
}

const percent = (n: number | null) => (n === null ? "?" : `${Math.round(n)}%`);

/** The owner's message for one problem, both languages; numbers only, no names. */
export function alertTexts(kind: AlertKind, row: ServerMetricsRow): { ru: string; "pt-BR": string } {
  const diskFree = (() => {
    const used = usedPercent(row.diskUsedMib, row.diskTotalMib);
    return used === null ? null : 100 - used;
  })();
  const freeGb =
    row.diskTotalMib !== null && row.diskUsedMib !== null
      ? (row.diskTotalMib - row.diskUsedMib) / 1024
      : null;
  const gb = freeGb === null ? "?" : freeGb.toFixed(1).replace(".", ",");
  const memory = percent(usedPercent(row.memUsedMib, row.memTotalMib));
  const load = row.load1X100 === null ? "?" : (row.load1X100 / 100).toFixed(2).replace(".", ",");
  switch (kind) {
    case "disk":
      return {
        ru: `Casa Prumo: на сервере мало места на диске, свободно ${percent(diskFree)} (${gb} ГБ). Когда место кончится, панель и бэкапы остановятся. Откройте Настройки → Сервер.`,
        "pt-BR": `Casa Prumo: pouco espaço em disco no servidor, ${percent(diskFree)} livre (${gb} GB). Quando acabar, o painel e os backups param. Abra Configurações → Servidor.`,
      };
    case "memory":
      return {
        ru: `Casa Prumo: память сервера занята на ${memory} уже ${SERVER_ALERTS.memoryMinutes} минут. Панель может замедлиться. Откройте Настройки → Сервер.`,
        "pt-BR": `Casa Prumo: a memória do servidor está ${memory} ocupada há ${SERVER_ALERTS.memoryMinutes} minutos. O painel pode ficar lento. Abra Configurações → Servidor.`,
      };
    case "load":
      return {
        ru: `Casa Prumo: процессор сервера перегружен уже ${SERVER_ALERTS.loadMinutes} минут (нагрузка ${load} на ${row.cores ?? "?"} ядра). Панель может замедлиться. Откройте Настройки → Сервер.`,
        "pt-BR": `Casa Prumo: o processador do servidor está sobrecarregado há ${SERVER_ALERTS.loadMinutes} minutos (carga ${load} para ${row.cores ?? "?"} núcleos). O painel pode ficar lento. Abra Configurações → Servidor.`,
      };
  }
}

/**
 * Collects this minute: reads the database, stores the row with the host's
 * numbers, and queues an alert for each problem not reported in the last
 * `repeatHours`. Returns the row and the alerts queued.
 */
export async function collectServerMetrics(
  db: DbExecutor,
  host: HostReading,
  now: Date = new Date(),
): Promise<{ row: ServerMetricsRow; alerts: AlertKind[] }> {
  const { row, rows } = await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const database = await readDatabase(tx, now);
    const row = await storeMinute(tx, host, database, now);
    const window = Math.max(SERVER_ALERTS.memoryMinutes, SERVER_ALERTS.loadMinutes);
    const rows = await tx
      .select()
      .from(schema.serverMetrics)
      .where(
        and(
          eq(schema.serverMetrics.resolution, "minute"),
          lt(schema.serverMetrics.ts, new Date(row.ts.getTime() + MINUTE)),
          gte(schema.serverMetrics.ts, new Date(row.ts.getTime() - (window - 1) * MINUTE)),
        ),
      )
      .orderBy(desc(schema.serverMetrics.ts));
    return { row, rows };
  });

  const alerts: AlertKind[] = [];
  for (const kind of problemsOf(rows)) {
    const told = await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      const [recent] = await tx
        .select({ id: schema.notificationOutbox.id })
        .from(schema.notificationOutbox)
        .where(
          and(
            eq(schema.notificationOutbox.eventType, "serverHealth"),
            eq(schema.notificationOutbox.entityId, kind),
            gt(
              schema.notificationOutbox.createdAt,
              new Date(now.getTime() - SERVER_ALERTS.repeatHours * 3_600_000),
            ),
          ),
        )
        .limit(1);
      return Boolean(recent);
    });
    if (told) continue;
    await queueNotification(
      db,
      { event: "serverHealth", entityType: "server", entityId: kind, texts: alertTexts(kind, row) },
      now,
    );
    alerts.push(kind);
  }
  return { row, alerts };
}

/** Average of whole numbers, null when none is known. */
function averageOf(values: readonly (number | null)[]): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : Math.round(known.reduce((s, v) => s + v, 0) / known.length);
}

const AVERAGED = [
  "load1X100",
  "load5X100",
  "load15X100",
  "memUsedMib",
  "swapUsedMib",
  "diskUsedMib",
  "dbSizeMib",
  "dbConnections",
  "queueBacklog",
  "walLagMinutes",
  "backupAgeMinutes",
] as const;
/** Kept from the hour's last minute (sizes of the machine, time since start). */
const LAST = ["cores", "memTotalMib", "swapTotalMib", "diskTotalMib", "uptimeSeconds"] as const;

/** One hourly row from the hour's minute rows (oldest first). */
export function hourOf(ts: Date, minutes: readonly ServerMetricsRow[]) {
  const last = minutes.at(-1)!;
  const row: Record<string, unknown> = { resolution: "hour", ts, samples: minutes.length };
  for (const key of AVERAGED) row[key] = averageOf(minutes.map((m) => m[key]));
  for (const key of LAST) row[key] = last[key];
  return row as typeof schema.serverMetrics.$inferInsert;
}

/**
 * Turns every finished hour of minute rows into one hourly row (again on a
 * repeat run: the same hour is replaced), then removes minute rows older than
 * 30 days and hourly rows older than a year.
 */
export async function rollupServerMetrics(
  db: DbExecutor,
  now: Date = new Date(),
): Promise<{ hours: number; removed: number }> {
  return db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const thisHour = startOfHour(now);
    const since = new Date(thisHour.getTime() - 48 * 3_600_000);
    const minutes = await tx
      .select()
      .from(schema.serverMetrics)
      .where(
        and(
          eq(schema.serverMetrics.resolution, "minute"),
          gte(schema.serverMetrics.ts, since),
          lt(schema.serverMetrics.ts, thisHour),
        ),
      )
      .orderBy(schema.serverMetrics.ts);
    const byHour = new Map<number, ServerMetricsRow[]>();
    for (const m of minutes) {
      const key = startOfHour(m.ts).getTime();
      byHour.set(key, [...(byHour.get(key) ?? []), m]);
    }
    for (const [key, list] of byHour) {
      const row = hourOf(new Date(key), list);
      const set = Object.fromEntries(
        Object.entries(row).filter(([key]) => key !== "resolution" && key !== "ts"),
      );
      await tx
        .insert(schema.serverMetrics)
        .values(row)
        .onConflictDoUpdate({ target: [schema.serverMetrics.resolution, schema.serverMetrics.ts], set });
    }
    const day = 86_400_000;
    const oldMinutes = await tx
      .delete(schema.serverMetrics)
      .where(
        and(
          eq(schema.serverMetrics.resolution, "minute"),
          lt(schema.serverMetrics.ts, new Date(now.getTime() - RETENTION.minuteDays * day)),
        ),
      )
      .returning({ ts: schema.serverMetrics.ts });
    const oldHours = await tx
      .delete(schema.serverMetrics)
      .where(
        and(
          eq(schema.serverMetrics.resolution, "hour"),
          lt(schema.serverMetrics.ts, new Date(now.getTime() - RETENTION.hourDays * day)),
        ),
      )
      .returning({ ts: schema.serverMetrics.ts });
    return { hours: byHour.size, removed: oldMinutes.length + oldHours.length };
  });
}
