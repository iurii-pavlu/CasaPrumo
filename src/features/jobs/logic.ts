/**
 * Pure schedule logic for Jobs (S-11, S-12): slots, load, free slots and
 * moves. Phase B reuses it on the server for `orders.scheduled_at` checks.
 */
import { jobSlots, jobsWeek, slotStartTime, type JobSlot, type ScheduledJob } from "@/demo/jobs";
import { orders } from "@/demo/orders";

/** A job's place in the week after the owner moved or reassigned it. */
export interface JobMove {
  date: string;
  time: string;
  installerId: string;
}

export type JobMoves = Readonly<Record<string, JobMove>>;

/** Slot of a start time: before 12:00, before 16:00, later. */
export function slotOf(time: string): JobSlot {
  const [h] = time.split(":").map(Number);
  if (h < 12) return "morning";
  if (h < 16) return "afternoon";
  return "evening";
}

/** ISO dates of the schedule week (Mon–Sat). */
export function weekDays(from: string = jobsWeek.from, days: number = jobsWeek.days): string[] {
  const [y, m, d] = from.split("-").map(Number);
  return Array.from({ length: days }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10),
  );
}

/** Seed jobs with the owner's moves applied, in date and time order. */
export function applyMoves(jobs: readonly ScheduledJob[], moves: JobMoves): ScheduledJob[] {
  return jobs
    .map((j) => (moves[j.id] ? { ...j, ...moves[j.id] } : j))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

export function jobsOn(jobs: readonly ScheduledJob[], date: string, installerId?: string): ScheduledJob[] {
  return jobs.filter((j) => j.date === date && (installerId === undefined || j.installerId === installerId));
}

/** Booked slots of the week against capacity, e.g. 13 of 18 = 72% (agrees with Metrics). */
export function weekLoad(
  jobs: readonly ScheduledJob[],
  installers: number,
  days: readonly string[] = weekDays(),
): { booked: number; total: number; percent: number } {
  const booked = jobs.filter((j) => days.includes(j.date)).length;
  const total = days.length * jobsWeek.slotsPerDay * installers;
  return { booked, total, percent: total === 0 ? 0 : Math.round((booked / total) * 100) };
}

/** Slots of the week where `installerId` has nothing, from `fromDate` on. */
export function freeSlots(
  jobs: readonly ScheduledJob[],
  installerId: string,
  fromDate: string,
  days: readonly string[] = weekDays(),
): { date: string; slot: JobSlot; time: string }[] {
  const taken = new Set(
    jobs.filter((j) => j.installerId === installerId).map((j) => `${j.date}|${slotOf(j.time)}`),
  );
  return days
    .filter((d) => d >= fromDate)
    .flatMap((date) =>
      jobSlots
        .filter((slot) => !taken.has(`${date}|${slot}`))
        .map((slot) => ({ date, slot, time: slotStartTime[slot] })),
    );
}

/** Free slots in one day for one installer. */
export function freeSlotsOn(jobs: readonly ScheduledJob[], installerId: string, date: string): number {
  return jobsWeek.slotsPerDay - jobsOn(jobs, date, installerId).length;
}

/** Only a job that has not started can be moved or reassigned. */
export function canChange(job: ScheduledJob): boolean {
  return job.status === "scheduled";
}

/** Minutes between two local "HH:mm" times of the same day. */
export function minutesBetweenTimes(from: string, to: string): number {
  const toMin = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  };
  return Math.max(0, toMin(to) - toMin(from));
}

/** Upcoming jobs whose building access is still not cleared. */
export function accessPending(jobs: readonly ScheduledJob[]): ScheduledJob[] {
  return jobs.filter((j) => j.status === "scheduled" && j.accessStatus === "pending");
}

/**
 * Address of the job's order on the Orders screen (`/orders?order=0145`), or
 * null when the order is not in the demo pipeline (older paid orders and
 * today's installer day live only in Jobs). Phase B: every job has its order.
 */
export function orderHref(orderNumber: string): string | null {
  if (!orders.some((o) => o.number === orderNumber)) return null;
  return `/orders?order=${encodeURIComponent(orderNumber.replace(/^#/, ""))}`;
}
