/**
 * Keeps `metric_values` (C-13, docs/BACKEND.md §20.1) equal to what the data
 * says now:
 *
 * - `refreshMetricValues` (`metrics_refresh`, every 15 minutes): today and
 *   yesterday. Yesterday too, because its last steps arrive after midnight (the
 *   paid step comes from a job) and its ad spend in the morning.
 * - `snapshotMetricValues` (`metrics_snapshot`, 02:45): every past day since
 *   the first one with data. A refund, a cancelled payment, a corrected amount,
 *   a margin counted again or a CSV of old days changes a day of any age, and
 *   nothing tells which one, so none is left out. A day whose figures did not
 *   change is not written.
 *
 * Both replace a day whole, so a run can be repeated. The metrics of now
 * (open cases, active partners) are written for today only: a past day cannot
 * be counted again, its last refresh stays.
 */
import { sql } from "drizzle-orm";
import type { MetricKey } from "@/features/metrics/definitions";
import { systemScope, withRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { localDate } from "@/server/repositories/db/shared";
import type { DayRange } from "./channels";
import { dayFigures, figureOf, metricsByDay, metricsOfNow, nowFigures, type DayFigure } from "./daily";

/** Rows written (new or changed) and rows removed because the day no longer has them. */
export interface ValuesChange {
  written: number;
  removed: number;
}

/** Ad spend cannot be entered before it (C-04); anything dated earlier is a mistyped date. */
const EARLIEST_DAY = "2020-01-01";

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** One writer at a time: at 02:45 both jobs start. */
const lock = (tx: DbExecutor) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:metric_values'))`);

/** Makes the stored rows of these metrics and days exactly `figures`. */
async function replaceDays(
  tx: DbExecutor,
  metrics: readonly MetricKey[],
  { from, to }: DayRange,
  figures: readonly DayFigure[],
): Promise<ValuesChange> {
  const rows = figures.map((f) => ({
    metric_key: f.metric,
    date: f.day,
    city_id: f.cityId,
    channel: f.channel,
    numerator: f.numerator,
    denominator: f.denominator,
    value: figureOf(f),
    n: f.n,
  }));
  const { rows: changed } = await tx.execute<{ written: number; removed: number }>(sql`
    with new as materialized (
      select * from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as r(
        metric_key text, date date, city_id uuid, channel lead_source,
        numerator bigint, denominator bigint, value numeric, n integer)
    ),
    gone as (
      delete from metric_values v
      where v.metric_key in (select jsonb_array_elements_text(${JSON.stringify(metrics)}::jsonb))
        and v.date between ${from}::date and ${to}::date
        and not exists (
          select 1 from new
          where new.metric_key = v.metric_key and new.date = v.date
            and new.city_id is not distinct from v.city_id and new.channel is not distinct from v.channel)
      returning 1
    ),
    put as (
      insert into metric_values as v (metric_key, date, city_id, channel, numerator, denominator, value, n)
      select metric_key, date, city_id, channel, numerator, denominator, value, n from new
      on conflict on constraint metric_values_key do update
        set numerator = excluded.numerator, denominator = excluded.denominator, value = excluded.value,
            n = excluded.n, updated_at = now()
        where (v.numerator, v.denominator, v.value, v.n)
          is distinct from (excluded.numerator, excluded.denominator, excluded.value, excluded.n)
      returning 1
    )
    select (select count(*)::int from put) as written, (select count(*)::int from gone) as removed`);
  return changed[0]!;
}

const sum = (a: ValuesChange, b: ValuesChange): ValuesChange => ({
  written: a.written + b.written,
  removed: a.removed + b.removed,
});

/** Today and yesterday, and the metrics of now. */
export async function refreshMetricValues(db: DbExecutor, now: Date = new Date()): Promise<ValuesChange> {
  const today = localDate(now);
  const range = { from: addDays(today, -1), to: today };
  return withRowScope(db, systemScope, async (tx) => {
    await lock(tx);
    const days = await replaceDays(tx, metricsByDay, range, await dayFigures(tx, range, now));
    const current = await replaceDays(
      tx,
      metricsOfNow,
      { from: today, to: today },
      await nowFigures(tx, today),
    );
    return sum(days, current);
  });
}

/** The first São Paulo day anything the metrics count happened; null in an empty database. */
async function firstDay(tx: DbExecutor): Promise<string | null> {
  const { rows } = await tx.execute<{ day: string | null }>(sql`
    select greatest(min(d), ${EARLIEST_DAY}::date)::text as day from (
      select min(ts at time zone 'America/Sao_Paulo')::date as d from metric_events
      union all select min(paid_at at time zone 'America/Sao_Paulo')::date from orders where deleted_at is null
      union all select min(date) from ad_spend_daily
      union all select min(scheduled_at at time zone 'America/Sao_Paulo')::date from jobs where deleted_at is null
      union all select min(opened_at at time zone 'America/Sao_Paulo')::date from cases where deleted_at is null
    ) as first`);
  return rows[0]?.day ?? null;
}

/** The range cut into São Paulo months, so one month is read and written at a time. */
export function monthsOf({ from, to }: DayRange): DayRange[] {
  const months: DayRange[] = [];
  for (let start = from; start <= to;) {
    const [y, m] = start.split("-").map(Number) as [number, number];
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    months.push({ from: start, to: last < to ? last : to });
    start = addDays(last, 1);
  }
  return months;
}

/**
 * Every past day, from the first one with data to yesterday, a month in one
 * transaction. Days before the first one lose their rows (a mistyped date that
 * was corrected).
 */
export async function snapshotMetricValues(
  db: DbExecutor,
  now: Date = new Date(),
  signal?: AbortSignal,
): Promise<ValuesChange> {
  const yesterday = addDays(localDate(now), -1);
  const first = await withRowScope(db, systemScope, firstDay);
  const from = first !== null && first < yesterday ? first : yesterday;
  let change = await withRowScope(db, systemScope, async (tx) => {
    await lock(tx);
    return replaceDays(tx, metricsByDay, { from: "0001-01-01", to: addDays(from, -1) }, []);
  });
  for (const month of monthsOf({ from, to: yesterday })) {
    signal?.throwIfAborted();
    change = sum(
      change,
      await withRowScope(db, systemScope, async (tx) => {
        await lock(tx);
        return replaceDays(tx, metricsByDay, month, await dayFigures(tx, month, now));
      }),
    );
  }
  return change;
}
