/**
 * The last time a job's cron schedule was due (S6, BACKEND §5), so the missed-run check can ask
 * whether that run happened. Five fields (minute, hour, day of month, month, day of week) with
 * `*`, numbers, lists, ranges and steps, read in the jobs' time zone as pg-boss does; when both the
 * day of month and the day of week are restricted, either one matches (classic cron). No library:
 * the schedules are the registry's own (`registry.ts`), checked by `assertValidJobs`.
 */

const FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
] as const;

interface Parsed {
  minutes: number[];
  hours: number[];
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  anyDay: boolean;
  anyWeekday: boolean;
}

function field(text: string, index: number): number[] {
  const { min, max } = FIELDS[index]!;
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    let from: number;
    let to: number;
    if (range === "*") [from, to] = [min, max];
    else if (range!.includes("-")) [from, to] = range!.split("-").map(Number) as [number, number];
    else [from, to] = [Number(range), stepText === undefined ? Number(range) : max];
    if (![from, to, step].every(Number.isInteger) || step < 1 || from < min || to > max || from > to)
      throw new Error(`Bad cron field "${text}"`);
    for (let v = from; v <= to; v += step) values.add(index === 4 && v === 7 ? 0 : v);
  }
  return [...values].sort((a, b) => a - b);
}

export function parseCron(expression: string): Parsed {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`Cron "${expression}" must have 5 fields`);
  const [m, h, dom, mon, dow] = parts.map((p, i) => field(p, i));
  return {
    minutes: m!,
    hours: h!,
    days: new Set(dom),
    months: new Set(mon),
    weekdays: new Set(dow),
    anyDay: parts[2] === "*",
    anyWeekday: parts[4] === "*",
  };
}

/** The wall clock of `instant` in `timeZone`, as UTC fields of a Date. */
function wallClock(instant: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return new Date(Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute")));
}

/** The instant whose wall clock in `timeZone` is `wall` (UTC fields). */
function fromWallClock(wall: Date, timeZone: string): Date {
  const guess = new Date(wall.getTime());
  const offset = wallClock(guess, timeZone).getTime() - guess.getTime();
  return new Date(wall.getTime() - offset);
}

/** How far back the search goes: longer than any schedule's gap (the weekly restore test). */
const SEARCH_DAYS = 40;

/** The newest time at or before `at` when `expression` was due in `timeZone`; null if none in 40 days. */
export function previousRun(expression: string, at: Date, timeZone: string): Date | null {
  const cron = parseCron(expression);
  const wall = wallClock(at, timeZone);
  const day = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()));
  for (let back = 0; back <= SEARCH_DAYS; back++) {
    const d = new Date(day.getTime() - back * 86_400_000);
    if (!cron.months.has(d.getUTCMonth() + 1)) continue;
    const domOk = cron.days.has(d.getUTCDate());
    const dowOk = cron.weekdays.has(d.getUTCDay());
    const dayOk =
      cron.anyDay && cron.anyWeekday ? true : cron.anyDay ? dowOk : cron.anyWeekday ? domOk : domOk || dowOk;
    if (!dayOk) continue;
    for (const hour of [...cron.hours].reverse()) {
      for (const minute of [...cron.minutes].reverse()) {
        const local = new Date(d.getTime() + hour * 3_600_000 + minute * 60_000);
        if (local.getTime() > wall.getTime()) continue;
        return fromWallClock(local, timeZone);
      }
    }
  }
  return null;
}
