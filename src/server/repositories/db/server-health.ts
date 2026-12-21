/**
 * Settings → Server from PostgreSQL (B-44b, docs/BACKEND.md §19): the newest
 * `server_metrics` minute, the last 24 hours averaged in 15-minute steps and
 * the `serverHealth` alerts of the last 30 days. Row-level security lets only
 * the owner read these tables; anyone else reads nothing.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type {
  ServerAlertKind,
  ServerHealthLive,
  ServerHealthPoint,
} from "@/features/settings/server-health-data";
import type { DbExecutor } from "@/server/audit/types";

const STEP_MS = 15 * 60_000;
const STALE_MS = 5 * 60_000;

const percent = (used: number | null, total: number | null) =>
  used === null || total === null || total <= 0 ? null : Math.round((used * 1000) / total) / 10;

export async function loadServerHealth(db: DbExecutor, now: Date = new Date()): Promise<ServerHealthLive> {
  const [latest] = await db
    .select()
    .from(schema.serverMetrics)
    .where(eq(schema.serverMetrics.resolution, "minute"))
    .orderBy(desc(schema.serverMetrics.ts))
    .limit(1);

  const since = new Date(Math.floor((now.getTime() - 86_400_000) / STEP_MS) * STEP_MS);
  const minutes = await db
    .select({
      ts: schema.serverMetrics.ts,
      load: schema.serverMetrics.load1X100,
      cores: schema.serverMetrics.cores,
      memUsed: schema.serverMetrics.memUsedMib,
      memTotal: schema.serverMetrics.memTotalMib,
      diskUsed: schema.serverMetrics.diskUsedMib,
      diskTotal: schema.serverMetrics.diskTotalMib,
    })
    .from(schema.serverMetrics)
    .where(and(eq(schema.serverMetrics.resolution, "minute"), gte(schema.serverMetrics.ts, since)))
    .orderBy(schema.serverMetrics.ts);

  const steps = new Map<number, typeof minutes>();
  for (const m of minutes) {
    const key = Math.floor(m.ts.getTime() / STEP_MS) * STEP_MS;
    steps.set(key, [...(steps.get(key) ?? []), m]);
  }
  const mean = (values: (number | null)[]) => {
    const known = values.filter((v): v is number => v !== null);
    return known.length === 0
      ? null
      : Math.round((known.reduce((s, v) => s + v, 0) / known.length) * 10) / 10;
  };
  const day: ServerHealthPoint[] = [];
  for (let at = since.getTime(); at <= now.getTime(); at += STEP_MS) {
    const list = steps.get(at) ?? [];
    day.push({
      at: new Date(at).toISOString(),
      // The load as a share of the cores, capped at 100 for the drawing.
      cpu: mean(
        list.map((m) => (m.load === null || !m.cores ? null : Math.min(100, Math.round(m.load / m.cores)))),
      ),
      memory: mean(list.map((m) => percent(m.memUsed, m.memTotal))),
      disk: mean(list.map((m) => percent(m.diskUsed, m.diskTotal))),
    });
  }

  // One alert per problem: the owner may get the same message on several chats.
  const alerts = await db
    .select({
      kind: schema.notificationOutbox.entityId,
      at: sql<Date>`min(${schema.notificationOutbox.createdAt})`,
    })
    .from(schema.notificationOutbox)
    .where(
      and(
        eq(schema.notificationOutbox.eventType, "serverHealth"),
        gte(schema.notificationOutbox.createdAt, new Date(now.getTime() - 30 * 86_400_000)),
      ),
    )
    .groupBy(
      schema.notificationOutbox.entityId,
      sql`date_trunc('minute', ${schema.notificationOutbox.createdAt})`,
    )
    .orderBy(desc(sql`min(${schema.notificationOutbox.createdAt})`));
  const last = alerts[0];

  return {
    at: latest ? latest.ts.toISOString() : null,
    stale: latest ? now.getTime() - latest.ts.getTime() > STALE_MS : true,
    now: latest
      ? {
          cpuLoad: latest.load1X100 === null ? null : latest.load1X100 / 100,
          cores: latest.cores,
          memoryUsedMiB: latest.memUsedMib,
          memoryTotalMiB: latest.memTotalMib,
          diskUsedMiB: latest.diskUsedMib,
          diskTotalMiB: latest.diskTotalMib,
          uptimeSeconds: latest.uptimeSeconds,
          dbSizeMiB: latest.dbSizeMib,
          dbConnections: latest.dbConnections,
          queue: latest.queueBacklog,
          walLagMinutes: latest.walLagMinutes,
          backupAgeMinutes: latest.backupAgeMinutes,
        }
      : null,
    day,
    incidents30d: alerts.length,
    lastIncident: last ? { kind: last.kind as ServerAlertKind, at: new Date(last.at).toISOString() } : null,
  };
}
