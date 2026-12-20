/**
 * When a follow-up of a sent quote falls due (B-18, docs/BACKEND.md §4.3):
 * +24 h (`retorno_24h`) and +72 h (`ultimo_72h`) after the quote went out,
 * moved forward to the next moment inside the working hours (Mon–Fri
 * 08–18, Sat 08–12 by default; the setting `company.workingHours`). Times
 * are São Paulo's (UTC−3 all year: Brazil keeps no summer time since 2019).
 */
import type { FollowUpKind } from "@/demo/leads";

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type WorkingHours = Readonly<Record<Weekday, { from: string; to: string } | null>>;

export const WORKING_HOURS_KEY = "company.workingHours";

export const DEFAULT_WORKING_HOURS: WorkingHours = {
  mon: { from: "08:00", to: "18:00" },
  tue: { from: "08:00", to: "18:00" },
  wed: { from: "08:00", to: "18:00" },
  thu: { from: "08:00", to: "18:00" },
  fri: { from: "08:00", to: "18:00" },
  sat: { from: "08:00", to: "12:00" },
  sun: null,
};

export const FOLLOW_UP_HOURS: Readonly<Record<FollowUpKind, number>> = { retorno_24h: 24, ultimo_72h: 72 };

const DAYS: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const OFFSET_MS = 3 * 3_600_000;

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A stored value as working hours, or null when it does not parse (every day, "HH:MM", from < to, one open day at least). */
export function parseWorkingHours(value: unknown): WorkingHours | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = value as Record<string, unknown>;
  if (Object.keys(entries).length !== DAYS.length) return null;
  const result: Partial<Record<Weekday, { from: string; to: string } | null>> = {};
  for (const day of DAYS) {
    if (!(day in entries)) return null;
    const v = entries[day];
    if (v === null) {
      result[day] = null;
      continue;
    }
    if (typeof v !== "object" || Array.isArray(v)) return null;
    const { from, to, ...rest } = v as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || typeof from !== "string" || typeof to !== "string") return null;
    if (!HHMM.test(from) || !HHMM.test(to) || minutesOf(from) >= minutesOf(to)) return null;
    result[day] = { from, to };
  }
  if (DAYS.every((d) => result[d] === null)) return null;
  return result as WorkingHours;
}

/** The first instant at or after `at` inside the working hours. */
export function nextWorkingInstant(at: Date, hours: WorkingHours): Date {
  // São Paulo wall clock as UTC fields.
  const local = new Date(at.getTime() - OFFSET_MS);
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
  for (let offset = 0; offset < 8; offset += 1) {
    const start = dayStart + offset * 86_400_000;
    const window = hours[DAYS[new Date(start).getUTCDay()]];
    if (!window) continue;
    const from = minutesOf(window.from);
    const to = minutesOf(window.to);
    if (offset === 0 && minute >= to) continue;
    if (offset === 0 && minute >= from) return at;
    return new Date(start + from * 60_000 + OFFSET_MS);
  }
  throw new Error("Working hours have no open day");
}

/** When the follow-up `kind` of a quote sent at `sentAt` falls due. */
export function followUpDueAt(sentAt: Date, kind: FollowUpKind, hours: WorkingHours): Date {
  return nextWorkingInstant(new Date(sentAt.getTime() + FOLLOW_UP_HOURS[kind] * 3_600_000), hours);
}
