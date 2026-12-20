/**
 * Sending queued notifications (B-32a, docs/BACKEND.md §16.3, job
 * `notification_dispatch` every minute). One run, in one transaction under a
 * transaction lock, so two runs never send the same row:
 *
 * 1. takes the rows that are due (oldest first, at most `MAX_PER_RUN` messages);
 * 2. checks the rule again: a rule switched off since the row was queued
 *    skips it (urgent alerts of the server cannot be switched off);
 * 3. finds the person's linked Telegram chat; an inactive person or no chat
 *    skips the row (said in the row and the log, never lost silently);
 * 4. sends: an instant row on its own; rows of a digest (hourly, daily,
 *    weekly) of the same event for the same person as one message;
 * 5. a failed send waits 1, 2, 4, 8 minutes and is tried again; the fifth
 *    failure marks it failed;
 * 6. every message sent or failed for good is journalled (who, which event,
 *    how many, never the text), as the server (`job`); a run that only waits
 *    or skips writes no entry.
 *
 * Telegram allows about one message a second per chat: messages to the same
 * chat in one run are spaced by `CHAT_GAP_MS`. Rows left over wait for the
 * next run, a minute later.
 */
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext } from "@/server/audit/context";
import { appendAuditEvents } from "@/server/audit/journal";
import type { AuditEventInput, DbExecutor } from "@/server/audit/types";
import type { BotLocale, TelegramClient } from "@/server/telegram";
import { loadRule } from "./outbox";
import { DEFAULT_RULES, type ServerEvent } from "./rules";

/** Messages sent at most per run. */
export const MAX_PER_RUN = 30;
/** Rows read at most per run (a digest may join many rows into one message). */
const MAX_ROWS = 300;
/** Pause between two messages to the same chat. */
export const CHAT_GAP_MS = 1100;
/** Sends tried at most, then the row is failed. */
export const MAX_ATTEMPTS = 5;

/** Longest digest message; Telegram takes 4096 characters. */
const MAX_TEXT = 4000;

const DIGEST_HEAD: Record<BotLocale, (n: number) => string> = {
  ru: (n) => `Casa Prumo · сводка, ${n} шт.:`,
  "pt-BR": (n) => `Casa Prumo · resumo, ${n} itens:`,
};

const EVENT_RU: Partial<Record<ServerEvent, string>> = {
  pixReceived: "Pix получен",
  unmatchedPayment: "Pix без заказа",
  auditChainBroken: "цепочка журнала нарушена",
};

export interface DispatchResult {
  /** Another run holds the lock: this one did nothing. */
  busy: boolean;
  /** Messages sent (a digest counts once). */
  sent: number;
  /** Rows marked sent (several per digest). */
  rowsSent: number;
  skipped: number;
  /** Sends that failed and wait for a retry. */
  retrying: number;
  /** Rows failed for good. */
  failed: number;
}

type Row = typeof schema.notificationOutbox.$inferSelect;

export interface DispatchOptions {
  now?: Date;
  /** Waits between messages to one chat; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** `telegram` or `mock`, stored with each sent row. */
  providerName?: string;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function textOf(rows: readonly Row[], locale: BotLocale): string {
  const pick = (r: Row) => {
    const texts = r.texts as Partial<Record<BotLocale, string>>;
    return texts[locale] ?? texts.ru ?? texts["pt-BR"] ?? "";
  };
  if (rows.length === 1) return pick(rows[0]);
  const lines = [DIGEST_HEAD[locale](rows.length), ...rows.map((r) => `• ${pick(r)}`)];
  const text = lines.join("\n");
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/** Runs one dispatch with the given Telegram client. */
export async function dispatchNotifications(
  db: DbExecutor,
  client: TelegramClient,
  options: DispatchOptions = {},
): Promise<DispatchResult> {
  const now = options.now ?? new Date();
  const sleep = options.sleep ?? realSleep;
  const provider = options.providerName ?? "telegram";
  const result: DispatchResult = { busy: false, sent: 0, rowsSent: 0, skipped: 0, retrying: 0, failed: 0 };

  await db.transaction(async (tx) => {
    const entries: AuditEventInput[] = [];
    const audit = { record: (event: AuditEventInput) => void entries.push(event) };
    const [{ locked }] = (
      await tx.execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended('notification_dispatch', 0)) as locked`,
      )
    ).rows;
    if (!locked) {
      result.busy = true;
      return;
    }
    await setRowScope(tx, systemScope);

    const due = await tx
      .select()
      .from(schema.notificationOutbox)
      .where(and(eq(schema.notificationOutbox.status, "pending"), lte(schema.notificationOutbox.dueAt, now)))
      .orderBy(asc(schema.notificationOutbox.dueAt), asc(schema.notificationOutbox.createdAt))
      .limit(MAX_ROWS)
      .for("update");

    // Instant rows alone; digest rows of one event and person together.
    const groups = new Map<string, Row[]>();
    for (const row of due) {
      const key = row.delivery === "instant" ? row.id : `${row.userId}:${row.eventType}:${row.delivery}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }

    const finish = async (rows: readonly Row[], patch: Partial<Row>) => {
      for (const row of rows)
        await tx
          .update(schema.notificationOutbox)
          .set({ ...patch, updatedAt: now })
          .where(eq(schema.notificationOutbox.id, row.id));
    };
    const lastSentTo = new Map<number, number>();
    const rules = new Map<string, Awaited<ReturnType<typeof loadRule>>>();

    for (const rows of groups.values()) {
      if (result.sent + result.retrying + result.failed >= MAX_PER_RUN) break;
      const first = rows[0];
      const event = first.eventType as ServerEvent;
      if (!DEFAULT_RULES.has(event)) {
        await finish(rows, { status: "skipped", lastError: "unknown_event" });
        result.skipped += rows.length;
        continue;
      }
      if (!rules.has(event)) rules.set(event, await loadRule(tx, event));
      if (!rules.get(event)!.enabled) {
        await finish(rows, { status: "skipped", lastError: "disabled" });
        result.skipped += rows.length;
        continue;
      }

      const [person] = await tx
        .select({
          name: schema.users.name,
          status: schema.users.status,
          locale: schema.users.locale,
          chatId: schema.telegramRecipients.chatId,
        })
        .from(schema.users)
        .leftJoin(
          schema.telegramRecipients,
          and(
            eq(schema.telegramRecipients.userId, schema.users.id),
            isNull(schema.telegramRecipients.unlinkedAt),
          ),
        )
        .where(eq(schema.users.id, first.userId));
      if (!person || person.status !== "active") {
        await finish(rows, { status: "skipped", lastError: "inactive" });
        result.skipped += rows.length;
        continue;
      }
      if (person.chatId === null) {
        await finish(rows, { status: "skipped", lastError: "no_chat" });
        result.skipped += rows.length;
        console.warn(`[notify] ${event}: the person has no linked Telegram chat; not sent`);
        continue;
      }

      const wait = (lastSentTo.get(person.chatId) ?? 0) + CHAT_GAP_MS - Date.now();
      if (lastSentTo.has(person.chatId) && wait > 0) await sleep(wait);
      const label = EVENT_RU[event] ?? event;
      try {
        await client.sendMessage({ chatId: person.chatId, text: textOf(rows, person.locale) });
        lastSentTo.set(person.chatId, Date.now());
        await finish(rows, { status: "sent", sentAt: now, provider, lastError: null });
        result.sent += 1;
        result.rowsSent += rows.length;
        audit.record({
          section: "settings",
          action: "notification_sent",
          entityType: "notification_outbox",
          entityId: first.id,
          summaryRu: `Уведомление в Telegram (${label}${rows.length > 1 ? `, сводка из ${rows.length}` : ""}) отправлено: ${person.name}`,
          diff: {
            after: {
              event,
              userId: first.userId,
              rows: rows.length,
              delivery: first.delivery,
              urgent: first.urgent,
              entityType: first.entityType,
              entityId: first.entityId,
              provider,
            },
          },
        });
      } catch (error) {
        lastSentTo.set(person.chatId, Date.now());
        const name = error instanceof Error ? error.name : "Error";
        const attempts = first.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          await finish(rows, { status: "failed", attempts, lastError: name });
          result.failed += rows.length;
          audit.record({
            section: "settings",
            action: "notification_sent",
            entityType: "notification_outbox",
            entityId: first.id,
            summaryRu: `Уведомление в Telegram (${label}) не доставлено после ${attempts} попыток: ${person.name}`,
            diff: {
              after: { event, userId: first.userId, rows: rows.length, attempts, error: name, provider },
            },
            result: "error",
            errorCode: "SEND_FAILED",
          });
        } else {
          const retryAt = new Date(now.getTime() + 2 ** (attempts - 1) * 60_000);
          await finish(rows, { attempts, lastError: name, dueAt: retryAt });
          result.retrying += rows.length;
        }
        console.error(`[notify] ${event}: send failed (${name}), attempt ${attempts}`);
      }
    }
    // Rows skipped or waiting for a retry are committed without an entry; every message sent or failed has one.
    await appendAuditEvents(tx, systemContext("job"), entries);
  });
  return result;
}
