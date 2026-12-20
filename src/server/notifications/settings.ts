/**
 * Settings → «ИИ и уведомления» → «Уведомления в Telegram» on the database
 * (B-32b, docs/BACKEND.md §16.3). The owner switches an event on or off, picks
 * how often and when it comes, and sets the quiet hours; each change is one
 * journal entry in the caller's `withAudit` transaction. Rules are rows of
 * `notification_rules` (one per event, upserted); the quiet hours are the
 * versioned setting `notifications.quiet_hours` (a save adds the next version,
 * like the company settings). Who gets an event and whether it is urgent stay
 * as agreed: the screen does not change them, and the server's own alerts
 * (`auditChainBroken`) cannot be edited at all.
 */
import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  dailyTimes,
  deliveries,
  notificationRules as agreedRules,
  weeklySlots,
  type Delivery,
  type NotificationEvent,
} from "@/demo/settings";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";
import { FIXED_EVENTS, QUIET_HOURS, ruleFromRow, type Rule } from "./rules";

export const QUIET_HOURS_KEY = "notifications.quiet_hours";

export type QuietHours = { from: string; to: string };

/** Quiet hours start and end on a full hour (the screen offers 00:00…23:00). */
export const QUIET_HOUR_OPTIONS: readonly string[] = Array.from(
  { length: 24 },
  (_, h) => `${String(h).padStart(2, "0")}:00`,
);

export type NotificationSettingsErrorCode = "FORBIDDEN" | "INVALID" | "UNCHANGED";

export class NotificationSettingsError extends Error {
  // No parameter property: the worker runs this file with Node's type stripping.
  readonly code: NotificationSettingsErrorCode;
  constructor(code: NotificationSettingsErrorCode, message: string) {
    super(message);
    this.name = "NotificationSettingsError";
    this.code = code;
  }
}

/** Events the screen lists, in its order. */
export const SCREEN_EVENTS: readonly NotificationEvent[] = agreedRules.map((r) => r.event);

export interface NotificationSettings {
  rules: Rule[];
  quiet: QuietHours;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validQuietHours(value: unknown): QuietHours | null {
  if (!value || typeof value !== "object") return null;
  const { from, to } = value as Record<string, unknown>;
  if (typeof from !== "string" || typeof to !== "string") return null;
  if (!QUIET_HOUR_OPTIONS.includes(from) || !QUIET_HOUR_OPTIONS.includes(to) || from === to) return null;
  return { from, to };
}

/** The quiet hours in force at `at`; a stored value that does not parse uses 21:00–07:00. */
export async function loadQuietHours(db: DbExecutor, at: Date): Promise<QuietHours> {
  return validQuietHours(await settingAt(db, QUIET_HOURS_KEY, at)) ?? { ...QUIET_HOURS };
}

/** The rules of the screen's events and the quiet hours. Run with the owner's or the system scope. */
export async function loadNotificationSettings(db: DbExecutor, at: Date): Promise<NotificationSettings> {
  const rows = await db.select().from(schema.notificationRules);
  const byEvent = new Map(rows.map((r) => [r.eventType, r]));
  return {
    rules: SCREEN_EVENTS.map((event) => ruleFromRow(event, byEvent.get(event))),
    quiet: await loadQuietHours(db, at),
  };
}

async function asOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new NotificationSettingsError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new NotificationSettingsError("FORBIDDEN", "Only the active owner edits the notification rules");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

export interface RulePatch {
  enabled?: boolean;
  delivery?: Delivery;
  /** "HH:MM" for daily, a weekly slot id for weekly; ignored otherwise. */
  at?: string | null;
}

/** `rule` with `patch`; a daily or weekly rule with no valid time gets the screen's default. */
export function patchedRule(rule: Rule, patch: RulePatch): Rule | null {
  const delivery = patch.delivery ?? rule.delivery;
  if (!deliveries.includes(delivery)) return null;
  const wanted = patch.at !== undefined ? patch.at : rule.at;
  let at: string | null = null;
  if (delivery === "daily") at = wanted && dailyTimes.includes(wanted) ? wanted : "09:00";
  if (delivery === "weekly") at = weeklySlots.some((s) => s.id === wanted) ? wanted : "mon0730";
  if (patch.at !== undefined && patch.at !== null && patch.at !== at) return null;
  return { ...rule, enabled: patch.enabled ?? rule.enabled, delivery, at };
}

const deliveryRu: Record<Delivery, string> = {
  instant: "сразу",
  hourly: "раз в час",
  daily: "раз в день",
  weekly: "раз в неделю",
};

function describeRu(rule: Rule): string {
  if (!rule.enabled) return "выключено";
  return `${deliveryRu[rule.delivery]}${rule.at ? ` (${rule.at})` : ""}`;
}

/**
 * Saves one event's rule inside the caller's `withAudit` transaction. Refuses
 * a person who is not the active owner, an event the screen does not list or
 * the server keeps fixed, a time the screen does not offer, and a change that
 * changes nothing (the transaction then rolls back with no entry).
 */
export async function saveNotificationRule(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  event: string,
  patch: RulePatch,
  at: Date = new Date(),
): Promise<Rule> {
  await asOwner(tx, actorId);
  if (!SCREEN_EVENTS.includes(event as NotificationEvent) || FIXED_EVENTS.has(event as NotificationEvent))
    throw new NotificationSettingsError("INVALID", `Unknown notification event ${event}`);
  const key = event as NotificationEvent;
  // Two saves of one event at once would both read the old rule; one waits for the other.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`notification_rule:${key}`}, 0))`);
  const [row] = await tx
    .select()
    .from(schema.notificationRules)
    .where(eq(schema.notificationRules.eventType, key));
  const before = ruleFromRow(key, row);
  const after = patchedRule(before, patch);
  if (!after) throw new NotificationSettingsError("INVALID", "The rule is outside what the screen offers");
  if (after.enabled === before.enabled && after.delivery === before.delivery && after.at === before.at)
    throw new NotificationSettingsError("UNCHANGED", "Nothing changed");

  const values = {
    enabled: after.enabled,
    recipients: after.recipients,
    delivery: after.delivery,
    at: after.at,
    urgent: after.urgent,
    updatedBy: actorId,
    updatedAt: at,
  };
  await tx
    .insert(schema.notificationRules)
    .values({ eventType: key, ...values })
    .onConflictDoUpdate({ target: schema.notificationRules.eventType, set: values });

  audit.record({
    section: "settings",
    action: "update",
    entityType: "notification_rule",
    entityId: key,
    summaryRu: `Уведомление «${key}»: ${describeRu(before)} → ${describeRu(after)}`,
    diff: {
      before: { enabled: before.enabled, delivery: before.delivery, at: before.at },
      after: { enabled: after.enabled, delivery: after.delivery, at: after.at },
    },
  });
  return after;
}

/** Saves the quiet hours from `at` as the next version of the setting, journalled. */
export async function saveQuietHours(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: QuietHours,
  at: Date = new Date(),
): Promise<QuietHours> {
  await asOwner(tx, actorId);
  const quiet = validQuietHours(next);
  if (!quiet) throw new NotificationSettingsError("INVALID", "Quiet hours are full hours and not equal");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${QUIET_HOURS_KEY}, 0))`);
  const before = await loadQuietHours(tx, at);
  if (before.from === quiet.from && before.to === quiet.to)
    throw new NotificationSettingsError("UNCHANGED", "Nothing changed");
  const [max] = await tx
    .select({ version: sql<number>`coalesce(max(${schema.settings.version}), 0)::int` })
    .from(schema.settings)
    .where(eq(schema.settings.key, QUIET_HOURS_KEY));
  await tx.insert(schema.settings).values({
    key: QUIET_HOURS_KEY,
    value: quiet,
    version: (max?.version ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: QUIET_HOURS_KEY,
    summaryRu: `Тихие часы уведомлений: ${before.from}–${before.to} → ${quiet.from}–${quiet.to}`,
    diff: { before, after: quiet },
  });
  return quiet;
}
