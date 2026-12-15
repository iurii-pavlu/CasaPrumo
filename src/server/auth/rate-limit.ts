import { sql } from "drizzle-orm";
import type { DbExecutor } from "../audit";

export interface RateLimitHit {
  /** Attempts in the current window, this one included. */
  count: number;
  allowed: boolean;
  /** True for the first attempt over the limit: the one worth a journal entry. */
  firstRefused: boolean;
}

/**
 * Counts one attempt for `key` in a fixed window and says whether it is
 * within `max` (docs/BACKEND.md §6). One atomic upsert, so two requests at
 * once cannot both slip under the limit. Old windows are reset in place;
 * `pruneRateLimits` deletes keys that have been quiet for a day.
 */
export async function hitRateLimit(
  db: DbExecutor,
  key: string,
  { max, windowSeconds }: { max: number; windowSeconds: number },
): Promise<RateLimitHit> {
  const { rows } = await db.execute<{ count: number }>(sql`
    insert into auth_rate_limits as r (key, window_start, count)
    values (${key}, now(), 1)
    on conflict (key) do update set
      count = case when r.window_start <= now() - make_interval(secs => ${windowSeconds}) then 1 else r.count + 1 end,
      window_start = case when r.window_start <= now() - make_interval(secs => ${windowSeconds}) then now() else r.window_start end
    returning count`);
  const count = Number(rows[0]?.count ?? 1);
  return { count, allowed: count <= max, firstRefused: count === max + 1 };
}

export async function pruneRateLimits(db: DbExecutor): Promise<void> {
  await db.execute(sql`delete from auth_rate_limits where window_start < now() - interval '1 day'`);
}

/** Attempts already counted for `key` in its current window (0 when the window has ended); counts nothing. */
export async function peekRateLimit(
  db: DbExecutor,
  key: string,
  { windowSeconds }: { windowSeconds: number },
): Promise<number> {
  const { rows } = await db.execute<{ count: number }>(sql`
    select count from auth_rate_limits
     where key = ${key} and window_start > now() - make_interval(secs => ${windowSeconds})`);
  return Number(rows[0]?.count ?? 0);
}
