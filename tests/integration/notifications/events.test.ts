import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { newDeviceText, notifyNewDevice } from "@/server/auth/new-device-alert";
import { alertText, notifyOwner } from "@/server/backups/alerts";
import { chainBreakTexts, logChainBreak } from "@/server/jobs/audit-chain-check";
import { intakeLead } from "@/server/leads/intake";
import { newLeadText, queueNewLeadNotification } from "@/server/leads/lead-alert";
import { dispatchNotifications } from "@/server/notifications/dispatch";
import { notificationSamples } from "@/server/notifications/samples";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { pixReceivedText, queuePixNotifications } from "@/server/payments/pix-alert";
import type { ReceivedPix } from "@/server/payments/types";
import { TelegramMockAdapter } from "@/server/telegram";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-31b: every notification the panel sends today, end to end on a real PostgreSQL as the app role:
// the real source (lead intake, Pix booking, backup alert, new-device sign-in, journal check) →
// notification_outbox by the rules → notification_dispatch → the Telegram stub. Each test checks
// the exact text, who gets it (the owner in Russian, the order's installer in Portuguese), that
// nobody else does, and the quiet hours. Invented data only.

const sp = (local: string) => new Date(`${local}-03:00`);
const OWNER_CHAT = 61_000_001;
const INSTALLER_CHAT = 61_000_002;
const OTHER_INSTALLER_CHAT = 61_000_003;
const noWait = async () => {};

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

/** Owner (ru) and installers B (pt-BR, on order B) and A (not on it), each with a linked chat. */
async function setUp(tx: DbExecutor, w: World) {
  return asOwner(tx, async () => {
    await tx.execute(sql`delete from notification_outbox`);
    await tx.execute(sql`delete from notification_rules`);
    await tx.execute(sql`update telegram_recipients set unlinked_at = now() where unlinked_at is null`);
    const owner = (
      await tx.execute<{ id: string }>(
        sql`select id from users where role = 'owner' and status = 'active' order by email limit 1`,
      )
    ).rows[0].id;
    await tx.execute(sql`update users set locale = 'ru' where id = ${owner}`);
    await tx.execute(sql`update users set locale = 'pt-BR' where id in (${w.installerA}, ${w.installerB})`);
    for (const [userId, chatId] of [
      [owner, OWNER_CHAT],
      [w.installerB, INSTALLER_CHAT],
      [w.installerA, OTHER_INSTALLER_CHAT],
    ] as const)
      await tx.execute(
        sql`insert into telegram_recipients (kind, user_id, chat_id) values ('user', ${userId}, ${chatId})`,
      );
    return owner;
  });
}

/** Sends what is due at `now` and returns the messages per chat. */
async function deliver(tx: DbExecutor, now: Date) {
  const bot = new TelegramMockAdapter({ log: () => {} });
  await dispatchNotifications(tx, bot, { now, sleep: noWait });
  return bot.sent.map((m) => ({ chat: m.chatId, text: m.text }));
}

function bank() {
  return new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
}

/** Installer B finishes the job; the order waits for its Pix. */
async function finishB(tx: DbExecutor, w: World) {
  const pix = bank();
  await readyToFinish(tx, w.installerB, w.jobB);
  await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
  const [charge] = await rows<{ txid: string }>(
    tx,
    sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
  );
  return { pix, txid: charge.txid };
}

const stray = (amountCents: number): ReceivedPix => ({
  e2eId: "E00000000202612211300EVENTS00001",
  txid: null,
  amountCents,
  paidAt: new Date(),
  pixKey: "mock-pix-key@casaprumo.invalid",
  payerInfo: null,
  payerNameMasked: "Joana S.",
  refunds: [],
});

const webhook = { provider: "mock", source: "webhook" } as const;

describe("Every Telegram notification from its source to the chat (B-31b)", () => {
  it("new lead: the owner gets the order, city and source, never the client's name or phone", async () => {
    await inWorld(async (tx, w) => {
      const owner = await setUp(tx, w);
      const city = (await rows<{ slug: string }>(tx, sql`select slug from cities order by slug limit 1`))[0]
        .slug;
      const saved = await withAudit(
        tx,
        { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
        (inner, audit) =>
          intakeLead(inner, audit, owner, {
            phone: "(47) 99988-7766",
            name: "Cliente Novo Teste",
            cityId: city,
            district: "Centro",
            task: "Cortina na sala",
            source: "ig_ads",
            campaignCode: "(ig03)",
            consent: false,
          }),
      );
      const now = sp("2026-12-21T10:00:00");
      expect(await queueNewLeadNotification(tx, saved, now)).toBe(1);
      const sent = await deliver(tx, now);
      expect(sent).toEqual([{ chat: OWNER_CHAT, text: newLeadText(saved, "ru") }]);
      expect(sent[0].text).toContain(`заказ ${saved.orderNumber}`);
      expect(sent[0].text).toContain("IG реклама (IG03)");
      expect(sent[0].text).toContain("новый клиент");
      expect(sent[0].text).not.toMatch(/Cliente Novo|99988|7766/);
    });
  });

  it("Pix paid: the owner in Russian and the order's installer in Portuguese, the payer never named", async () => {
    await inWorld(async (tx, w) => {
      await setUp(tx, w);
      const { pix, txid } = await finishB(tx, w);
      const received = pix.simulatePayment({ txid, payerName: "Joana Silva" }).pix;
      const outcome = await bookPix(tx, systemContext("webhook"), received, webhook);
      const now = sp("2026-12-21T11:00:00");
      expect(await queuePixNotifications(tx, [{ pix: received, outcome }], now)).toBe(2);
      const sent = await deliver(tx, now);
      const item = { pix: received, outcome };
      expect(sent).toEqual(
        expect.arrayContaining([
          { chat: OWNER_CHAT, text: pixReceivedText(item, "ru") },
          { chat: INSTALLER_CHAT, text: pixReceivedText(item, "pt-BR") },
        ]),
      );
      expect(sent).toHaveLength(2); // installer A is not on the order
      expect(sent.find((m) => m.chat === OWNER_CHAT)!.text).toMatch(
        /получен Pix R\$\s450,00, заказ #\d+ оплачен\./,
      );
      expect(sent.find((m) => m.chat === INSTALLER_CHAT)!.text).toMatch(
        /Pix de R\$\s450,00 recebido, pedido #\d+ pago\./,
      );
      expect(JSON.stringify(sent)).not.toContain("Joana");
    });
  });

  it("Pix without an order: urgent, the owner only, also inside the quiet hours", async () => {
    await inWorld(async (tx, w) => {
      await setUp(tx, w);
      const received = stray(8_000);
      const outcome = await bookPix(tx, systemContext("webhook"), received, webhook);
      expect(outcome.kind).toBe("unmatched");
      const night = sp("2026-12-21T23:30:00");
      await queuePixNotifications(tx, [{ pix: received, outcome }], night);
      const sent = await deliver(tx, night);
      expect(sent).toEqual([{ chat: OWNER_CHAT, text: pixReceivedText({ pix: received, outcome }, "ru") }]);
      expect(sent[0].text).toContain("Сопоставьте его с заказом");
    });
  });

  it("quiet hours: a paid Pix at night waits until 07:00, then goes once", async () => {
    await inWorld(async (tx, w) => {
      await setUp(tx, w);
      const { pix, txid } = await finishB(tx, w);
      const received = pix.simulatePayment({ txid }).pix;
      const outcome = await bookPix(tx, systemContext("webhook"), received, webhook);
      await queuePixNotifications(tx, [{ pix: received, outcome }], sp("2026-12-21T22:30:00"));
      expect(await deliver(tx, sp("2026-12-21T22:31:00"))).toEqual([]);
      expect(await deliver(tx, sp("2026-12-22T06:59:00"))).toEqual([]);
      const morning = await deliver(tx, sp("2026-12-22T07:00:00"));
      expect(morning.map((m) => m.chat).sort()).toEqual([OWNER_CHAT, INSTALLER_CHAT].sort());
      expect(await deliver(tx, sp("2026-12-22T07:05:00"))).toEqual([]);
    });
  });

  it("a deactivated installer or an unlinked chat gets nothing", async () => {
    await inWorld(async (tx, w) => {
      await setUp(tx, w);
      const { pix, txid } = await finishB(tx, w);
      const received = pix.simulatePayment({ txid }).pix;
      const outcome = await bookPix(tx, systemContext("webhook"), received, webhook);
      await asOwner(tx, () =>
        tx.execute(sql`update users set status = 'inactive' where id = ${w.installerB}`),
      );
      const now = sp("2026-12-21T11:00:00");
      await queuePixNotifications(tx, [{ pix: received, outcome }], now);
      await asOwner(tx, () =>
        tx.execute(sql`update telegram_recipients set unlinked_at = now() where chat_id = ${OWNER_CHAT}`),
      );
      expect(await deliver(tx, now)).toEqual([]);
    });
  });

  it("backup failed, new device, broken journal: urgent, to the owner only, at night too", async () => {
    await inWorld(async (tx, w) => {
      await setUp(tx, w);
      const night = sp("2026-12-21T03:10:00");
      const alert = { kind: "backup_failed", error: "disk full", attempts: 3, lastOkAt: null } as const;
      await notifyOwner(tx, alert, night);
      const signIn = {
        userId: w.installerB,
        name: "Mestre Dois",
        role: "installer" as const,
        label: "Chrome · Android",
        ip: "203.0.113.7",
        at: night,
      };
      await notifyNewDevice(tx, signIn);
      await logChainBreak({ seq: 77, id: "x", reason: "hash" }, tx);
      // The chain alert is queued with the real clock; send everything due by then.
      const sent = await deliver(tx, new Date(Math.max(Date.now(), night.getTime()) + 1000));
      expect(sent.every((m) => m.chat === OWNER_CHAT)).toBe(true);
      expect(sent.map((m) => m.text).sort()).toEqual(
        [alertText(alert, "ru"), newDeviceText(signIn, "ru"), chainBreakTexts(77).ru].sort(),
      );
    });
  });

  it("a switched-off rule sends nothing; the journal alert cannot be switched off", async () => {
    await inWorld(async (tx, w) => {
      await setUp(tx, w);
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into notification_rules (event_type, enabled, recipients, delivery, at, urgent)
              values ('backupFailed', false, 'owner', 'instant', null, true),
                     ('auditChainBroken', false, 'owner', 'instant', null, true)`,
        ),
      );
      await notifyOwner(tx, { kind: "wal_recovered" }, sp("2026-12-21T10:00:00"));
      await logChainBreak({ seq: 78, id: "y", reason: "hash" }, tx);
      const sent = await deliver(tx, new Date(Date.now() + 1000));
      expect(sent).toEqual([{ chat: OWNER_CHAT, text: chainBreakTexts(78).ru }]);
    });
  });
});

describe("telegram:check samples (B-31b)", () => {
  it("cover every event that has a sender, in both languages, marked as samples, without real data", () => {
    const samples = notificationSamples();
    expect(new Set(samples.map((s) => s.event))).toEqual(
      new Set([
        "newLead",
        "pixReceived",
        "unmatchedPayment",
        "backupFailed",
        "newDeviceLogin",
        "auditChainBroken",
        "morningDigest",
        "serverHealth",
        "pixAttention",
        "booksMismatch",
        "jobProblem",
        "humanRequested",
        "aiVisibility",
      ]),
    );
    for (const s of samples) {
      expect(s.text.ru.startsWith("[Образец] Casa Prumo")).toBe(true);
      expect(s.text["pt-BR"].startsWith("[Exemplo] Casa Prumo")).toBe(true);
      expect(s.text.ru.length).toBeLessThanOrEqual(4096);
    }
  });
});
