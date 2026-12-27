/**
 * Queueing notifications (B-32a, docs/BACKEND.md §16.3: "services emit events
 * → notification_outbox"). A service hands over the event, what it is about
 * and the message in both languages; the rule decides who is told (the active
 * owners, and the installers concerned when the rule says so), whether it goes
 * at all, and when (`dueAt`). One row per person; the dispatch job sends them.
 * The same event about the same thing for the same person within 10 minutes is
 * queued once (dedupe). Runs as the server (`system` row scope), in a
 * transaction of its own or inside the caller's.
 */
import { and, eq, gt, inArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import type { BotLocale } from "@/server/telegram";
import { DEDUPE_WINDOW_MS, dueAt, ruleFromRow, type Rule, type ServerEvent } from "./rules";
import { loadQuietHours } from "./settings";

export type NotificationTexts = Record<BotLocale, string>;

export interface NotificationEventInput {
  event: ServerEvent;
  /** What it is about: dedupe key and the journal. */
  entityType: string;
  entityId: string;
  /** The message in each language; plain text (B-30: no parse mode), no payer names or phones. */
  texts: NotificationTexts;
  /** Installers concerned (their own job or order), told when the rule says `ownerAndInstaller`. */
  installerIds?: readonly string[];
  /** Replaces the rule's urgent mark for this one message (C-09: urgent only inside working hours). */
  urgent?: boolean;
}

export interface QueuedResult {
  /** Rows queued. */
  queued: number;
  /** People left out because the same event was queued for them in the last 10 minutes. */
  deduped: number;
  /** The rule is switched off: nothing queued. */
  disabled: boolean;
}

/** The rule in force for `event`: the stored row, else the default. */
export async function loadRule(tx: DbExecutor, event: ServerEvent): Promise<Rule> {
  const [row] = await tx
    .select()
    .from(schema.notificationRules)
    .where(eq(schema.notificationRules.eventType, event));
  return ruleFromRow(event, row);
}

async function queueIn(tx: DbExecutor, input: NotificationEventInput, now: Date): Promise<QueuedResult> {
  await setRowScope(tx, systemScope);
  const stored = await loadRule(tx, input.event);
  const rule = { ...stored, urgent: input.urgent ?? stored.urgent };
  if (!rule.enabled) return { queued: 0, deduped: 0, disabled: true };

  const owners = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.role, "owner"), eq(schema.users.status, "active")));
  const installers =
    rule.recipients === "ownerAndInstaller" && (input.installerIds?.length ?? 0) > 0
      ? await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(
            and(
              inArray(schema.users.id, [...input.installerIds!]),
              eq(schema.users.role, "installer"),
              eq(schema.users.status, "active"),
            ),
          )
      : [];
  const people = [...new Set([...owners, ...installers].map((u) => u.id))];

  const due = dueAt(rule, now, await loadQuietHours(tx, now));
  let queued = 0;
  let deduped = 0;
  for (const userId of people) {
    const dedupeKey = `${input.event}:${input.entityType}:${input.entityId}:${userId}`;
    const [recent] = await tx
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.dedupeKey, dedupeKey),
          gt(schema.notificationOutbox.createdAt, new Date(now.getTime() - DEDUPE_WINDOW_MS)),
        ),
      )
      .limit(1);
    if (recent) {
      deduped += 1;
      continue;
    }
    await tx.insert(schema.notificationOutbox).values({
      eventType: input.event,
      entityType: input.entityType,
      entityId: input.entityId,
      dedupeKey,
      userId,
      texts: input.texts,
      urgent: rule.urgent,
      delivery: rule.urgent ? "instant" : rule.delivery,
      dueAt: due,
      createdAt: now,
    });
    queued += 1;
  }
  return { queued, deduped, disabled: false };
}

/**
 * Queues `input` in a transaction of its own (pass a database), or inside the
 * caller's open transaction (`inTransaction: true`), where it then sets the
 * `system` row scope for the rest of that transaction.
 */
export async function queueNotification(
  db: DbExecutor,
  input: NotificationEventInput,
  now: Date = new Date(),
  options: { inTransaction?: boolean } = {},
): Promise<QueuedResult> {
  if (options.inTransaction) return queueIn(db, input, now);
  return db.transaction((tx) => queueIn(tx, input, now));
}
