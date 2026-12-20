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
