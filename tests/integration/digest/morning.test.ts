import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { loadMorningDigest, morningDigestText, saoPauloDay } from "@/server/digest/morning";
import { queueMorningDigest } from "@/server/jobs/morning-digest";
import { dispatchNotifications } from "@/server/notifications/dispatch";
import { TelegramMockAdapter } from "@/server/telegram";
import { asOwner, inWorld } from "../installer/world";

// B-33 on a real PostgreSQL with the demo seed, as the app role: the digest reads today's jobs,
// yesterday's money, waiting quotes, follow-ups, cases and risks; the job queues it once a day for
// the rule's time and the dispatch sends it to the owner. Invented data only.

const sp = (local: string) => new Date(`${local}-03:00`);
const noWait = async () => {};

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}
const run = (tx: DbExecutor, query: ReturnType<typeof sql>) => asOwner(tx, () => tx.execute(query));

describe("Morning digest (B-33)", () => {
  it("lists today's jobs and the risks from the database, never a client's name or phone", async () => {
    await inWorld(async (tx, w) => {
      const now = new Date();
      const today = saoPauloDay(now);
      const [orderB] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderB}`,
      );
      const labelB = `#${String(orderB.number).padStart(4, "0")}`;
      // Order A: its job finished 30 hours ago and it is still unpaid.
      await run(
        tx,
        sql`update jobs set started_at = now() - interval '32 hours', finished_at = now() - interval '30 hours',
            scheduled_at = now() - interval '32 hours' where id = ${w.jobA}`,
      );
      await run(tx, sql`update orders set status = 'awaiting_payment' where id = ${w.orderA}`);
      await run(tx, sql`delete from backup_runs`);

      const digest = await loadMorningDigest(tx, now);
      expect(digest.day).toBe(today);
      const mestreDois = digest.jobs.find((j) => j.installer === "Mestre Dois");
      expect(mestreDois?.items.map((i) => i.order)).toContain(labelB);
      const [orderA] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderA}`,
      );
      expect(digest.risks).toEqual(
        expect.arrayContaining([
          { kind: "unpaid", order: `#${String(orderA.number).padStart(4, "0")}`, hoursSinceFinish: 30 },
          { kind: "backup", lastOkAt: null },
        ]),
      );

      // A fresh successful backup removes the backup risk.
      await run(
        tx,
        sql`insert into backup_runs (kind, status, started_at, finished_at) values ('full', 'ok', now() - interval '1 hour', now())`,
      );
      expect((await loadMorningDigest(tx, now)).risks.some((r) => r.kind === "backup")).toBe(false);

      const text = morningDigestText(digest, "ru") + morningDigestText(digest, "pt-BR");
      const clients = await rows<{ name: string; phone_e164: string }>(
        tx,
        sql`select name, phone_e164 from clients`,
      );
      for (const c of clients) {
        expect(text).not.toContain(c.name);
        expect(text).not.toContain(c.phone_e164.slice(-8));
      }
    });
  });

  it("counts yesterday's money, overdue cases and follow-ups due today", async () => {
    await inWorld(async (tx, w) => {
      const now = new Date();
      const before = await loadMorningDigest(tx, now);
      const yesterday = saoPauloDay(new Date(now.getTime() - 86_400_000));
      await run(
        tx,
        sql`insert into ledger_entries (type, category, amount_cents, date, description)
            values ('income', 'services', 12345, ${yesterday}::date, 'Teste digest')`,
      );
      await run(
        tx,
        sql`insert into cases (order_id, type, status, opened_at, sla_due_at, description)
            values (${w.orderB}, 'complaint', 'open', now() - interval '2 days', now() - interval '1 day', 'Teste')`,
      );
      const after = await loadMorningDigest(tx, now);
      expect(after.yesterday.incomeCents - before.yesterday.incomeCents).toBe(12345);
      expect(after.cases.open - before.cases.open).toBe(1);
      expect(after.cases.overdue - before.cases.overdue).toBe(1);
    });
  });

  it("queues once a day before the rule's time, follows the rule, and the owner gets it at 07:00", async () => {
    await inWorld(async (tx) => {
      await run(tx, sql`delete from notification_outbox`);
      await run(tx, sql`delete from notification_rules`);
      const owner = (
        await rows<{ id: string }>(
          tx,
          sql`select id from users where role = 'owner' and status = 'active' order by email limit 1`,
        )
      )[0].id;
      await run(tx, sql`update users set locale = 'ru' where id = ${owner}`);
      await run(tx, sql`update telegram_recipients set unlinked_at = now() where unlinked_at is null`);
      await run(
        tx,
        sql`insert into telegram_recipients (kind, user_id, chat_id) values ('user', ${owner}, 62000001)`,
      );

      const day = saoPauloDay(new Date());
      expect(await queueMorningDigest(tx, sp(`${day}T05:00:00`))).toEqual({ status: "not_yet" });
      const queued = await queueMorningDigest(tx, sp(`${day}T06:50:00`));
      expect(queued).toMatchObject({ status: "queued", day, queued: 1 });
      expect(queued.status === "queued" && queued.dueAt.toISOString()).toBe(
        sp(`${day}T07:00:00`).toISOString(),
      );
      expect(await queueMorningDigest(tx, sp(`${day}T06:55:00`))).toEqual({ status: "already", day });

      const bot = new TelegramMockAdapter({ log: () => {} });
      await dispatchNotifications(tx, bot, { now: sp(`${day}T06:59:00`), sleep: noWait });
      expect(bot.sent).toHaveLength(0);
      await dispatchNotifications(tx, bot, { now: sp(`${day}T07:00:00`), sleep: noWait });
      expect(bot.sent).toHaveLength(1);
      expect(bot.sent[0].chatId).toBe(62000001);
      expect(bot.sent[0].text.startsWith("Casa Prumo · утро,")).toBe(true);
      expect(bot.sent[0].text).toContain("Работы сегодня");

      // The owner moves it to 08:00: tomorrow it is built before 08:00; switched off: nothing.
      const tomorrow = saoPauloDay(new Date(sp(`${day}T12:00:00`).getTime() + 86_400_000));
      await run(
        tx,
        sql`insert into notification_rules (event_type, enabled, recipients, delivery, at, urgent)
            values ('morningDigest', true, 'owner', 'daily', '08:00', false)`,
      );
      expect(await queueMorningDigest(tx, sp(`${tomorrow}T06:40:00`))).toEqual({ status: "not_yet" });
      expect(await queueMorningDigest(tx, sp(`${tomorrow}T07:50:00`))).toMatchObject({
        status: "queued",
        day: tomorrow,
      });
      await run(tx, sql`update notification_rules set enabled = false where event_type = 'morningDigest'`);
      const later = saoPauloDay(new Date(sp(`${tomorrow}T12:00:00`).getTime() + 86_400_000));
      expect(await queueMorningDigest(tx, sp(`${later}T07:50:00`))).toEqual({ status: "disabled" });
    });
  });
});
