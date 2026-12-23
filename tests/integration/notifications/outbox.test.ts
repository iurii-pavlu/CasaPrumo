import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { logChainBreak } from "@/server/jobs/audit-chain-check";
import { dispatchNotifications } from "@/server/notifications/dispatch";
import { queueNotification, type NotificationEventInput } from "@/server/notifications/outbox";
import { queuePixNotifications } from "@/server/payments/pix-alert";
import type { ReceivedPix } from "@/server/payments/types";
import { TelegramMockAdapter } from "@/server/telegram";
import { asOwner, inWorld } from "../installer/world";

// B-32a on a real PostgreSQL, as the app role with row-level security: services
// queue notifications by the rules, the dispatch sends what is due through
// Telegram (quiet hours, urgent, digests, retries), skips what cannot go and
// journals every send. A switched-off rule queues nothing; the same event about
// the same thing is queued once in 10 minutes.

// São Paulo is UTC−03:00 all year.
const sp = (local: string) => new Date(`${local}-03:00`);

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' order by email limit 1`,
    )
  )[0]!.id;

/** Gives the person a linked Telegram chat (as `/start <code>` would). */
const link = (tx: DbExecutor, userId: string, chatId: number) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into telegram_recipients (kind, user_id, chat_id) values ('user', ${userId}, ${chatId})`,
    ),
  );

const outbox = (tx: DbExecutor) =>
  rows<{
    event_type: string;
    user_id: string;
    status: string;
    attempts: number;
    last_error: string | null;
    delivery: string;
    urgent: boolean;
    due_at: Date;
  }>(
    tx,
    sql`select event_type, user_id, status, attempts, last_error, delivery, urgent, due_at from notification_outbox order by created_at, user_id`,
  );

const journal = (tx: DbExecutor, after: number) =>
  rows<{ summary_ru: string; result: string; error_code: string | null; channel: string }>(
    tx,
    sql`select summary_ru, result, error_code, channel from audit_events where action = 'notification_sent' and seq > ${after} order by seq`,
  );

const mark = async (tx: DbExecutor) =>
  Number((await rows<{ seq: string | null }>(tx, sql`select max(seq) as seq from audit_events`))[0].seq ?? 0);

const event = (patch: Partial<NotificationEventInput> = {}): NotificationEventInput => ({
  event: "pixReceived",
  entityType: "payment",
  entityId: "p-1",
  texts: { ru: "Casa Prumo: получен Pix R$ 450,00.", "pt-BR": "Casa Prumo: Pix de R$ 450,00 recebido." },
  ...patch,
});

const noWait = async () => {};

async function clean(tx: DbExecutor) {
  await asOwner(tx, async () => {
    await tx.execute(sql`delete from notification_outbox`);
    await tx.execute(sql`delete from notification_rules`);
    await tx.execute(sql`update telegram_recipients set unlinked_at = now() where unlinked_at is null`);
  });
}

describe("Notification queue and dispatch (B-32a)", () => {
  it("queues for the owner and the order's installer, dedupes, and sends what is due with a journal entry", async () => {
    await inWorld(async (tx, w) => {
      await clean(tx);
      const owner = await ownerOf(tx);
      await link(tx, owner, 1001);
      const before = await mark(tx);
      const now = sp("2026-12-21T10:00:00");

      const first = await queueNotification(tx, event({ installerIds: [w.installerB] }), now);
      expect(first).toEqual({ queued: 2, deduped: 0, disabled: false });
      // The same event about the same payment within 10 minutes: queued once.
      const again = await queueNotification(
        tx,
        event({ installerIds: [w.installerB] }),
        new Date(now.getTime() + 60_000),
      );
      expect(again).toMatchObject({ queued: 0, deduped: 2 });

      const telegram = new TelegramMockAdapter({ log: () => {} });
      const result = await dispatchNotifications(tx, telegram, { now, sleep: noWait, providerName: "mock" });
      expect(result).toMatchObject({ sent: 1, rowsSent: 1, skipped: 1 });
      expect(telegram.sent.map((m) => [m.chatId, m.text])).toEqual([
        [1001, "Casa Prumo: получен Pix R$ 450,00."],
      ]);
      const queue = await outbox(tx);
      expect(queue.find((r) => r.user_id === owner)).toMatchObject({ status: "sent" });
      // The installer has no linked chat: skipped and said so, never lost silently.
      expect(queue.find((r) => r.user_id === w.installerB)).toMatchObject({
        status: "skipped",
        last_error: "no_chat",
      });

      const entries = await journal(tx, before);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ result: "ok", channel: "schedule" });
      expect(entries[0].summary_ru).toContain("Pix получен");
      expect(entries[0].summary_ru).not.toContain("450");

      // Nothing left: a second run sends nothing and writes no entry.
      expect(await dispatchNotifications(tx, telegram, { now, sleep: noWait })).toMatchObject({
        sent: 0,
        skipped: 0,
      });
      expect(await journal(tx, before)).toHaveLength(1);
    });
  });

  it("holds a message in quiet hours, sends urgent ones at once, and queues nothing for a switched-off rule", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await ownerOf(tx);
      await link(tx, owner, 1002);
      const night = sp("2026-12-21T23:00:00");
      await queueNotification(tx, event({ entityId: "night" }), night);
      await queueNotification(tx, event({ event: "unmatchedPayment", entityId: "stray" }), night);

      const telegram = new TelegramMockAdapter({ log: () => {} });
      await dispatchNotifications(tx, telegram, { now: new Date(night.getTime() + 60_000), sleep: noWait });
      // The unmatched Pix is urgent by default; the other waits for 07:00.
      expect(telegram.sent).toHaveLength(1);
      const waiting = (await outbox(tx)).find((r) => r.event_type === "pixReceived");
      expect(waiting).toMatchObject({ status: "pending" });
      expect(new Date(waiting!.due_at).getTime()).toBe(sp("2026-12-22T07:00:00").getTime());
      await dispatchNotifications(tx, telegram, { now: sp("2026-12-22T07:00:00"), sleep: noWait });
      expect(telegram.sent).toHaveLength(2);

      await asOwner(tx, () =>
        tx.execute(
          sql`insert into notification_rules (event_type, enabled, recipients, delivery, urgent) values ('pixReceived', false, 'owner', 'instant', false)`,
        ),
      );
      expect(await queueNotification(tx, event({ entityId: "off" }), night)).toEqual({
        queued: 0,
        deduped: 0,
        disabled: true,
      });
    });
  });

  it("joins a daily digest into one message at its time", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await ownerOf(tx);
      await link(tx, owner, 1003);
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into notification_rules (event_type, enabled, recipients, delivery, at, urgent) values ('pixReceived', true, 'owner', 'daily', '18:00', false)`,
        ),
      );
      for (const [i, at] of ["10:00", "12:30", "15:45"].entries())
        await queueNotification(
          tx,
          event({ entityId: `p-${i}`, texts: { ru: `Pix ${i + 1}`, "pt-BR": `Pix ${i + 1}` } }),
          sp(`2026-12-21T${at}:00`),
        );
      const telegram = new TelegramMockAdapter({ log: () => {} });
      expect(
        await dispatchNotifications(tx, telegram, { now: sp("2026-12-21T17:59:00"), sleep: noWait }),
      ).toMatchObject({ sent: 0 });
      const result = await dispatchNotifications(tx, telegram, {
        now: sp("2026-12-21T18:00:00"),
        sleep: noWait,
      });
      expect(result).toMatchObject({ sent: 1, rowsSent: 3 });
      expect(telegram.sent[0].text).toBe("Casa Prumo · сводка, 3 шт.:\n• Pix 1\n• Pix 2\n• Pix 3");
    });
  });

  it("retries a failed send with a growing wait, then marks it failed and journals it", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await ownerOf(tx);
      await link(tx, owner, 1004);
      const before = await mark(tx);
      let now = sp("2026-12-21T10:00:00");
      await queueNotification(
        tx,
        event({ event: "auditChainBroken", entityType: "audit_events", entityId: "7" }),
        now,
      );
      const telegram = new TelegramMockAdapter({ log: () => {} });
      telegram.blockChat(1004);
      const waits: number[] = [];
      for (let i = 1; i <= 5; i += 1) {
        const result = await dispatchNotifications(tx, telegram, { now, sleep: noWait });
        const [row] = await outbox(tx);
        expect(row.attempts).toBe(i);
        if (i < 5) {
          expect(result.retrying).toBe(1);
          waits.push((new Date(row.due_at).getTime() - now.getTime()) / 60_000);
          now = new Date(row.due_at);
        } else {
          expect(result.failed).toBe(1);
          expect(row).toMatchObject({ status: "failed", last_error: "TelegramError" });
        }
      }
      expect(waits).toEqual([1, 2, 4, 8]);
      const [entry] = await journal(tx, before);
      expect(entry).toMatchObject({ result: "error", error_code: "SEND_FAILED" });
    });
  });

  it("queues the Pix messages (B-24b, B-25a) and the urgent journal alert through the rules", async () => {
    await inWorld(async (tx, w) => {
      await clean(tx);
      const owner = await ownerOf(tx);
      const pix: ReceivedPix = {
        e2eId: "E00000000202612211000NOTIFY00001",
        txid: null,
        amountCents: 45_000,
        paidAt: new Date(),
        pixKey: "mock-pix-key@casaprumo.invalid",
        payerInfo: null,
        payerNameMasked: "Joana S.",
        refunds: [],
      };
      const queued = await queuePixNotifications(
        tx,
        [
          {
            pix,
            outcome: {
              kind: "booked",
              paymentId: "00000000-0000-7000-8000-000000000001",
              orderId: w.orderB,
              orderNumber: "#0142",
              orderStatus: "paid",
              confirmedCents: 45_000,
              finalAmountCents: 45_000,
              paid: null,
            },
          },
          {
            pix,
            outcome: {
              kind: "unmatched",
              paymentId: "00000000-0000-7000-8000-000000000002",
              reason: "no_txid",
              orderNumber: null,
            },
          },
          {
            pix,
            outcome: {
              kind: "duplicate",
              paymentId: "00000000-0000-7000-8000-000000000003",
              refundsReported: 0,
              refundCentsReported: 0,
            },
          },
        ],
        sp("2026-12-21T10:00:00"),
      );
      // Paid: the owner and B, who is on the order; unmatched: the owner only, urgent; a repeat: nothing.
      expect(queued).toBe(3);
      const queue = await outbox(tx);
      expect(
        queue
          .filter((r) => r.event_type === "pixReceived")
          .map((r) => r.user_id)
          .sort(),
      ).toEqual([owner, w.installerB].sort());
      expect(queue.filter((r) => r.event_type === "unmatchedPayment")).toEqual([
        expect.objectContaining({ user_id: owner, urgent: true }),
      ]);
      const texts = await rows<{ texts: Record<string, string> }>(
        tx,
        sql`select texts from notification_outbox`,
      );
      expect(JSON.stringify(texts)).not.toContain("Joana");

      await logChainBreak({ seq: 7, id: "x", reason: "hash" }, tx);
      expect((await outbox(tx)).filter((r) => r.event_type === "auditChainBroken")).toEqual([
        expect.objectContaining({ user_id: owner, urgent: true, status: "pending" }),
      ]);
    });
  });

  it("stops starting messages at the run's time budget; each message sent is kept as sent", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await ownerOf(tx);
      await link(tx, owner, 1009);
      const now = sp("2026-12-21T10:00:00");
      for (const id of ["p-1", "p-2", "p-3"]) await queueNotification(tx, event({ entityId: id }), now);

      // The clock passes the budget after the first message.
      const ticks = [0, 0];
      const clock = () => ticks.shift() ?? 60_000;
      const telegram = new TelegramMockAdapter({ log: () => {} });
      const first = await dispatchNotifications(tx, telegram, { now, sleep: noWait, clock });
      expect(first).toMatchObject({ sent: 1, rowsSent: 1 });
      expect((await outbox(tx)).map((r) => r.status).sort()).toEqual(["pending", "pending", "sent"]);

      // The next run sends the rest, and never the one already sent.
      const second = await dispatchNotifications(tx, telegram, { now, sleep: noWait });
      expect(second).toMatchObject({ sent: 2, rowsSent: 2 });
      expect(telegram.sent).toHaveLength(3);
      expect((await outbox(tx)).every((r) => r.status === "sent")).toBe(true);
    });
  });
});
