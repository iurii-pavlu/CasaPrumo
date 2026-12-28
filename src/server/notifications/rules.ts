/**
 * Notification rules and when a message may go (B-32a, docs/BACKEND.md §16.3).
 * Pure: the defaults are the rules agreed for Settings → «ИИ и уведомления»
 * (Phase A, `src/demo/settings.ts`) plus the server's own alerts; a row in
 * `notification_rules` replaces an event's default (the owner's edits, B-32b).
 *
 * Times are São Paulo time (BACKEND §1: Brazil keeps UTC−03:00 all year).
 * Quiet hours (default 21:00–07:00): a message that is not urgent waits for
 * their end. A digest (hourly, daily at HH:MM, weekly slot) waits for its slot.
 */
import {
  notificationRules as agreedRules,
  notificationTime,
  weeklySlots,
  type Delivery,
  type NotificationEvent,
  type RecipientGroup,
} from "@/demo/settings";

/** The events the server queues: the screen's, and alerts that only the owner gets. */
export type ServerEvent =
  | NotificationEvent
  | "auditChainBroken"
  | "serverHealth"
  | "pixAttention"
  | "serverUpdate"
  | "serverUpdateFailed"
  | "booksMismatch"
  | "jobProblem"
  | "humanRequested"
  | "aiVisibility";

export interface Rule {
  event: ServerEvent;
  enabled: boolean;
  recipients: RecipientGroup;
  delivery: Delivery;
  /** "HH:MM" for daily, a weekly slot id for weekly, null otherwise. */
  at: string | null;
  urgent: boolean;
}

/** BACKEND §8.4: a broken journal chain is urgent, for the owner, and cannot be switched off. */
const serverRules: readonly Rule[] = [
  {
    event: "auditChainBroken",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: true,
  },
  // BACKEND §19 (B-44a): the server is short of disk, memory or processor; the owner's, urgent.
  {
    event: "serverHealth",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: true,
  },
  // B-47 S2: money the owner must look at now: a Pix the bank reports refunded, a Pix the reconcile
  // could not book, a reconcile window cut at 7 days. The owner's, urgent, cannot be switched off.
  {
    event: "pixAttention",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: true,
  },
  // BACKEND §18 (B-43b): a new version, an update done, a reboot; the owner's, waits for quiet hours.
  {
    event: "serverUpdate",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  // An update that failed or rolled back: the owner's, urgent (the panel may be down or changed).
  {
    event: "serverUpdateFailed",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: true,
  },
  // S4 (B-47): the nightly books check found a difference; the owner's, not urgent (morning).
  {
    event: "booksMismatch",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  // BACKEND §5 (S6): a background job failed its last retry or missed its run; the owner's, not
  // urgent (it waits out the quiet hours). The backup jobs' problems go as `backupFailed`.
  {
    event: "jobProblem",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  // BACKEND §21 (C-09): someone in the Instagram Direct bot asks for a person. The owner's, cannot be
  // switched off; the bot's service marks it urgent inside the working hours, otherwise it waits for
  // the end of the quiet hours.
  {
    event: "humanRequested",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: false,
  },
  // BACKEND §22.2 (C-25): the weekly check of AI assistants has news: the first mention, a fall to
  // zero, a new competitor. The owner's, not urgent. Moves to the alert rules of C-17.
  {
    event: "aiVisibility",
    enabled: true,
    recipients: "owner",
    delivery: "instant",
    at: null,
    urgent: false,
  },
];

export const DEFAULT_RULES: ReadonlyMap<ServerEvent, Rule> = new Map(
  [...agreedRules, ...serverRules].map((r) => [r.event, { ...r }]),
);

/** Events whose rule the owner may not switch off or delay. */
export const FIXED_EVENTS: ReadonlySet<ServerEvent> = new Set([
  "auditChainBroken",
  "serverHealth",
  "pixAttention",
  "serverUpdate",
  "serverUpdateFailed",
  "booksMismatch",
  "jobProblem",
  "humanRequested",
  "aiVisibility",
]);

export const QUIET_HOURS = { from: notificationTime.quietFrom, to: notificationTime.quietTo } as const;

/** The same event about the same thing for the same person is not queued twice within this. */
export const DEDUPE_WINDOW_MS = 10 * 60 * 1000;

const DELIVERIES: readonly Delivery[] = ["instant", "hourly", "daily", "weekly"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A stored row as a rule; a row that does not make sense falls back to the default. */
export function ruleFromRow(
  event: ServerEvent,
  row:
    | { enabled: boolean; recipients: string; delivery: string; at: string | null; urgent: boolean }
    | undefined,
): Rule {
  const fallback = DEFAULT_RULES.get(event);
  if (!fallback) throw new Error(`Unknown notification event ${event}`);
  if (!row || FIXED_EVENTS.has(event)) return fallback;
  const delivery = DELIVERIES.includes(row.delivery as Delivery) ? (row.delivery as Delivery) : null;
  const recipients =
    row.recipients === "owner" || row.recipients === "ownerAndInstaller" ? row.recipients : null;
  const atOk =
    delivery === "daily"
      ? row.at !== null && HHMM.test(row.at)
      : delivery === "weekly"
        ? weeklySlots.some((s) => s.id === row.at)
        : true;
  if (!delivery || !recipients || !atOk) return fallback;
  return {
    event,
    enabled: row.enabled,
    recipients,
    delivery,
    at: delivery === "daily" || delivery === "weekly" ? row.at : null,
    urgent: row.urgent,
  };
}

// ── São Paulo clock ──────────────────────────────────────────────────────

const OFFSET_MS = 3 * 60 * 60 * 1000;

/** Local parts of an instant: day as YYYY-MM-DD, minutes since midnight, weekday 1 (Mon)…7 (Sun). */
export function localClock(at: Date): { day: string; minutes: number; weekday: number } {
  const local = new Date(at.getTime() - OFFSET_MS);
  const day = local.toISOString().slice(0, 10);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const weekday = ((local.getUTCDay() + 6) % 7) + 1;
  return { day, minutes, weekday };
}

/** The instant of local `day` at `minutes` past midnight. */
function instantOf(day: string, minutes: number): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) + minutes * 60_000 + OFFSET_MS);
}

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function inQuiet(minutes: number, from: number, to: number): boolean {
  return from <= to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

/** `at`, or the end of quiet hours when `at` falls in them. */
export function afterQuietHours(at: Date, quiet: { from: string; to: string } = QUIET_HOURS): Date {
  const { day, minutes } = localClock(at);
  const from = toMinutes(quiet.from);
  const to = toMinutes(quiet.to);
  if (!inQuiet(minutes, from, to)) return at;
  // Quiet hours end today (after midnight) or tomorrow (before it).
  const endDay = from > to && minutes >= from ? addDays(day, 1) : day;
  return instantOf(endDay, to);
}

/**
 * When a message of `rule` queued at `now` may go: urgent at once; instant at
 * once or at the end of quiet hours; a digest at its next slot (the next full
 * hour, the day's HH:MM, a weekly slot), also moved out of quiet hours.
 */
export function dueAt(rule: Rule, now: Date, quiet: { from: string; to: string } = QUIET_HOURS): Date {
  if (rule.urgent) return now;
  const { day, minutes, weekday } = localClock(now);
  let slot: Date;
  switch (rule.delivery) {
    case "instant":
      slot = now;
      break;
    case "hourly":
      slot = instantOf(day, (Math.floor(minutes / 60) + 1) * 60);
      break;
    case "daily": {
      const at = toMinutes(rule.at ?? "09:00");
      slot = instantOf(at > minutes ? day : addDays(day, 1), at);
      break;
    }
    case "weekly": {
      const times = weeklySlots.find((s) => s.id === rule.at)?.at ?? weeklySlots[0].at;
      let best: Date | null = null;
      for (const t of times)
        for (let ahead = 0; ahead <= 7; ahead += 1) {
          const wd = ((weekday - 1 + ahead) % 7) + 1;
          if (wd !== t.weekday) continue;
          const candidate = instantOf(addDays(day, ahead), toMinutes(t.time));
          if (candidate.getTime() <= now.getTime()) continue;
          if (!best || candidate < best) best = candidate;
          break;
        }
      slot = best ?? now;
      break;
    }
  }
  return afterQuietHours(slot, quiet);
}
