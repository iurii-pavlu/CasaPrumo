/**
 * The public health check (B-38a, docs/BACKEND.md §14, §18, §19): what the
 * container check, the reverse proxy and an outside uptime monitor ask. It
 * says only whether the panel can serve, never why not (the log has that).
 * With the database (`CP_DATA_SOURCE=db`) one `select 1` as the app's own
 * login must answer within the time limit; the demo has nothing to check.
 */
import { sql } from "drizzle-orm";
import type { DbExecutor } from "./audit/types";
import type { DataSource } from "./repositories/types";

/** Longer than a healthy answer ever takes, shorter than the container check's own limit. */
export const HEALTH_TIMEOUT_MS = 3_000;

export type Health = {
  ok: boolean;
  /** `skipped` in the demo, which reads no database. */
  database: "ok" | "down" | "skipped";
};

/** Never throws: a failure is logged and reported as `down`. */
export async function checkHealth(
  source: DataSource,
  database: () => Promise<DbExecutor>,
  timeoutMs: number = HEALTH_TIMEOUT_MS,
): Promise<Health> {
  if (source !== "db") return { ok: true, database: "skipped" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
    });
    const ping = (async () => {
      const db = await database();
      await db.execute(sql`select 1`);
    })();
    // A late rejection of the ping after the time limit must not become an unhandled one.
    ping.catch(() => {});
    await Promise.race([ping, timeout]);
    return { ok: true, database: "ok" };
  } catch (error) {
    console.error("[health] database check failed:", error instanceof Error ? error.message : String(error));
    return { ok: false, database: "down" };
  } finally {
    clearTimeout(timer);
  }
}

/** The worker records a run every minute (`server_metrics_collect`); silence this long means it is down. */
export const JOBS_STALE_MINUTES = 5;

export type JobsHealth = {
  ok: boolean;
  /** `skipped` in the demo, which runs no worker. */
  jobs: "ok" | "stale" | "down" | "skipped";
};

/**
 * `/api/health?jobs=1` (S6): whether the background worker is alive, for the outside uptime
 * monitor, since the worker cannot report its own absence. Healthy when `server_metrics_collect`
 * (every minute) started within the last 5 minutes (`job_runs`, read by its job-and-time index,
 * which the app's login may read). Never throws.
 */
export async function checkJobsHealth(
  source: DataSource,
  database: () => Promise<DbExecutor>,
  now: () => Date = () => new Date(),
  timeoutMs: number = HEALTH_TIMEOUT_MS,
): Promise<JobsHealth> {
  if (source !== "db") return { ok: true, jobs: "skipped" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
    });
    const read = (async () => {
      const db = await database();
      const { rows } = await db.execute<{ last: Date | string | null }>(
        sql`select max(started_at) as last from job_runs where job = 'server_metrics_collect'`,
      );
      return rows[0]?.last ? new Date(rows[0].last) : null;
    })();
    read.catch(() => {});
    const last = await Promise.race([read, timeout]);
    const fresh = last !== null && now().getTime() - last.getTime() <= JOBS_STALE_MINUTES * 60_000;
    return fresh ? { ok: true, jobs: "ok" } : { ok: false, jobs: "stale" };
  } catch (error) {
    console.error("[health] jobs check failed:", error instanceof Error ? error.message : String(error));
    return { ok: false, jobs: "down" };
  } finally {
    clearTimeout(timer);
  }
}
