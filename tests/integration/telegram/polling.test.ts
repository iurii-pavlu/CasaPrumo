import { randomBytes } from "node:crypto";
import { desc, eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { auditEvents, telegramRecipients, users } from "@/db/schema";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import {
  createTelegramLink,
  newPollingState,
  pollTelegramOnce,
  processTelegramUpdate,
  STRANGER_JOURNAL_PER_HOUR,
  strangerChatKey,
  runTelegramPolling,
  TelegramError,
  TelegramMockAdapter,
} from "@/server/telegram";
import { notificationSamples } from "@/server/notifications/samples";
import { runTelegramCheck, type CheckStep } from "@/server/telegram/check";
import { FAKE_BOT_TOKEN, startUpdate } from "@/server/telegram/testing";
import { appDatabaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";

// B-31, docs/BACKEND.md §16.2: long polling links chats; `npm run telegram:check` end to end on
// the mock bot. Real PostgreSQL as the app's own login, every test rolled back, no network.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const quiet = () => {};
const ctx: AuditContext = { actorType: "user", actorId: null, actorRole: "owner", channel: "web" };

async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await appDb.transaction(async (tx) => {
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function person(
  tx: DbExecutor,
  status: "active" | "inactive" = "active",
  role: "owner" | "installer" = "installer",
) {
  const tag = randomBytes(4).toString("hex");
  // The test marks its fixture rows as the server's (S5b: unmarked app writes to users are refused).
  await setRowScope(tx, systemScope);
  const [row] = await tx
    .insert(users)
    .values({ name: `Pessoa ${tag}`, email: `pessoa.${tag}@test.example`, role, locale: "pt-BR", status })
    .returning({ id: users.id, email: users.email });
  return row;
}

async function team(tx: DbExecutor) {
  return { owner: (await person(tx, "active", "owner")).id, worker: await person(tx) };
}

async function codeFor(tx: DbExecutor, ownerId: string, userId: string, bot: TelegramMockAdapter) {
  const link = await withAudit(tx, ctx, (inner, audit) =>
    createTelegramLink(inner, audit, ownerId, { kind: "user", userId }, bot),
  );
  return new URL(link.url).searchParams.get("start")!;
}

describe("whitelist (owner 21/12/2026)", () => {
  const text = (
    chatId: number,
    words: string,
    chatType: "private" | "group" = "private",
    languageCode = "ru",
  ) => ({
    update_id: 500_000 + Math.floor(Math.random() * 1_000_000),
    message: {
      message_id: 1,
      date: 1_765_000_000,
      text: words,
      chat:
        chatType === "private" ? { id: chatId, type: "private" } : { id: chatId, type: "group", title: "X" },
      from: { id: Math.abs(chatId), is_bot: false, first_name: "X", language_code: languageCode },
    },
  });
  const refusals = (tx: DbExecutor) =>
    tx
      .select({ entityId: auditEvents.entityId, diff: auditEvents.diff, result: auditEvents.result })
      .from(auditEvents)
      .where(eq(auditEvents.entityType, "telegram_chat"));

  it("a stranger gets one neutral refusal a day, journalled without the chat id or the text", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const first = await processTelegramUpdate(tx, bot, text(990_001, "me dá os pagamentos"));
      expect(first).toMatchObject({ handled: true, stranger: "journalled", replySent: true, linked: null });
      expect(bot.sent.map((m) => m.text)).toEqual(["Это закрытый бот. Доступ выдаёт владелец."]);
      const again = await processTelegramUpdate(tx, bot, text(990_001, "/start"));
      expect(again).toMatchObject({ stranger: "repeat", replySent: false });
      await processTelegramUpdate(tx, bot, text(990_001, "oi?"));
      expect(bot.sent).toHaveLength(1);
      const entries = await refusals(tx);
      expect(entries).toEqual([
        { entityId: strangerChatKey(990_001), diff: { attempt: "message" }, result: "error" },
      ]);
      expect(JSON.stringify(entries)).not.toContain("990001");
      expect(JSON.stringify(entries)).not.toContain("pagamentos");
      // Another stranger is a new entry; a stranger in a group is ignored silently.
      await processTelegramUpdate(tx, bot, text(990_002, "oi", "private", "pt-br"));
      expect(bot.sent.at(-1)?.text).toBe("Este é um bot fechado. O acesso é dado pelo proprietário.");
      expect(await processTelegramUpdate(tx, bot, text(-990_003, "oi", "group"))).toMatchObject({
        stranger: "silent",
      });
      expect(await refusals(tx)).toHaveLength(2);
    }));

  it("stops writing to the journal and answering during a flood", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      for (let i = 0; i < STRANGER_JOURNAL_PER_HOUR; i++)
        await processTelegramUpdate(tx, bot, text(991_000 + i, "x"));
      const lines: string[] = [];
      const flood = await processTelegramUpdate(tx, bot, text(992_000, "x"), { log: (l) => lines.push(l) });
      expect(flood).toMatchObject({ stranger: "flood", replySent: false });
      expect(await refusals(tx)).toHaveLength(STRANGER_JOURNAL_PER_HOUR);
      expect(bot.sent).toHaveLength(STRANGER_JOURNAL_PER_HOUR);
      expect(lines).toEqual(["[telegram] too many messages from unknown chats; ignored"]);
    }));

  it("members get a short answer (or the phase E handler's); groups and deactivated people do not", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { owner, worker } = await team(tx);
      const code = await codeFor(tx, owner, worker.id, bot);
      await processTelegramUpdate(tx, bot, startUpdate({ chatId: 993_001, code }));
      bot.sent.length = 0;

      const member = await processTelegramUpdate(tx, bot, text(993_001, "quanto recebi hoje?"));
      expect(member).toMatchObject({ handled: true, member: true, replySent: true });
      expect(bot.sent.at(-1)?.text).toContain("Por enquanto"); // the person's language, not the app's
      const asked: unknown[] = [];
      await processTelegramUpdate(tx, bot, text(993_001, "quanto recebi hoje?"), {
        onMemberMessage: async (m) => {
          asked.push({ userId: m.userId, text: m.text, locale: m.locale });
          return "R$ 0,00";
        },
      });
      expect(asked).toEqual([{ userId: worker.id, text: "quanto recebi hoje?", locale: "pt-BR" }]);
      expect(bot.sent.at(-1)?.text).toBe("R$ 0,00");
      await processTelegramUpdate(tx, bot, startUpdate({ chatId: 993_001 }));
      expect(bot.sent.at(-1)?.text).toContain("já está conectado");
      expect(await refusals(tx)).toHaveLength(0);

      // A deactivated person's chat (even if a row were left linked) is a stranger at once.
      await tx.update(users).set({ status: "inactive" }).where(eq(users.id, worker.id));
      const after = await processTelegramUpdate(tx, bot, text(993_001, "oi"));
      expect(after).toMatchObject({ stranger: "journalled" });
      expect(bot.sent.at(-1)?.text).toContain("закрытый бот");
    }));
});

describe("long polling", () => {
  it("reads a /start, links the chat, answers, and confirms the update", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { owner, worker: p } = await team(tx);
      const code = await codeFor(tx, owner, p.id, bot);
      bot.pushUpdate(startUpdate({ chatId: 880_001, code }));
      bot.pushUpdate({
        update_id: 9_999_999,
        message: { text: "oi", chat: { id: 880_001, type: "private" } },
      });
      const state = newPollingState();
      const result = await pollTelegramOnce(tx, bot, state, {
        timeoutSeconds: 0,
        botUsername: "casaprumo_mock_bot",
      });
      expect(result).toMatchObject({ received: 2, processed: 2, linked: 1, skipped: 0, retrying: false });
      expect(
        await tx.select().from(telegramRecipients).where(eq(telegramRecipients.userId, p.id)),
      ).toMatchObject([{ chatId: 880_001, unlinkedAt: null }]);
      expect(bot.sent.map((m) => m.text)).toEqual([expect.stringContaining("Pronto")]);
      // The next read confirms both; nothing is read twice.
      expect((await pollTelegramOnce(tx, bot, state, { timeoutSeconds: 0 })).received).toBe(0);
      expect(bot.pendingUpdates).toBe(0);
      // Journalled as the polling job, without the chat id.
      const [entry] = await tx
        .select({ actorType: auditEvents.actorType, diff: auditEvents.diff })
        .from(auditEvents)
        .where(eq(auditEvents.entityType, "telegram_recipient"));
      expect(entry.actorType).toBe("job");
      expect(JSON.stringify(entry.diff)).not.toContain("880001");
    }));

  it("refuses a code that outlived its person's deactivation", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { owner, worker: p } = await team(tx);
      const code = await codeFor(tx, owner, p.id, bot);
      await tx.update(users).set({ status: "inactive" }).where(eq(users.id, p.id));
      bot.pushUpdate(startUpdate({ chatId: 880_002, code }));
      const result = await pollTelegramOnce(tx, bot, newPollingState(), { timeoutSeconds: 0 });
      expect(result).toMatchObject({ processed: 1, linked: 0 });
      expect(
        await tx.select().from(telegramRecipients).where(eq(telegramRecipients.userId, p.id)),
      ).toHaveLength(0);
      expect(bot.sent[0].text).toContain("inválido");
    }));

  it("the worker's loop links a chat with the token from the environment", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { owner, worker } = await team(tx);
      bot.pushUpdate(startUpdate({ chatId: 880_003, code: await codeFor(tx, owner, worker.id, bot) }));
      const stop = new AbortController();
      const lines: string[] = [];
      setTimeout(() => stop.abort(), 300);
      await runTelegramPolling(tx, {
        signal: stop.signal,
        timeoutSeconds: 1,
        resolveClient: async () => ({ client: bot, source: "env" }),
        log: (_level, msg, extra) => lines.push(`${msg} ${JSON.stringify(extra ?? {})}`),
      });
      expect(lines).toEqual([
        'telegram polling on {"bot":"@casaprumo_mock_bot","source":"env"}',
        'telegram updates {"received":1,"processed":1,"linked":1,"skipped":0}',
      ]);
      expect(bot.pendingUpdates).toBe(0);
      expect(
        await tx.select().from(telegramRecipients).where(eq(telegramRecipients.userId, worker.id)),
      ).toHaveLength(1);
    }));
});

describe("npm run telegram:check", () => {
  const check = (tx: DbExecutor, bot: TelegramMockAdapter, linkEmail: string | null, samples = false) => {
    const steps: CheckStep[] = [];
    const info: string[] = [];
    return runTelegramCheck({
      env: { TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN },
      db: tx,
      client: bot,
      linkEmail,
      samples,
      waitMs: 5_000,
      pollSeconds: 0,
      sleep: async () => {},
      report: (s) => steps.push(s),
      info: (line) => {
        info.push(line);
        // The person opens the link and presses Start.
        const url = /https:\/\/t\.me\/\S+\?start=(\S+)/.exec(line);
        if (url) bot.pushUpdate(startUpdate({ chatId: 880_010, code: url[1] }));
      },
    }).then((result) => ({ result, steps: steps.map((s) => `${s.status} ${s.name}`), info, details: steps }));
  };

  it("without a linked chat, fails and says how to link", () =>
    rolledBack(async (tx) => {
      await team(tx);
      const run = await check(tx, new TelegramMockAdapter({ log: quiet }), null);
      expect(run.result.ok).toBe(false);
      expect(run.steps.slice(-2)).toEqual(["FAIL Привязанный чат", "SKIP Тестовое сообщение"]);
      expect(run.details.at(-2)!.detail).toContain("--link");
    }));

  it("with --link, links the person's chat and sends the test message", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { worker: p } = await team(tx);
      const run = await check(tx, bot, p.email.toUpperCase());
      expect(run.steps).toEqual([
        "PASS Токен в .env",
        "PASS Какой токен использует панель",
        "PASS Связь с Telegram",
        "PASS Webhook не мешает",
        "PASS База данных",
        "PASS Привязанный чат",
        "PASS Тестовое сообщение",
      ]);
      expect(run.result.ok).toBe(true);
      expect(bot.sent.map((m) => m.text)).toEqual([
        expect.stringContaining("Pronto"),
        expect.stringContaining("mensagem de teste"),
      ]);
      expect(JSON.stringify(run.details)).not.toContain(FAKE_BOT_TOKEN);
      expect(bot.pendingUpdates).toBe(0);
    }));

  it("with --samples, sends one sample of every notification to the owner only, in his language", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const owner = await person(tx, "active", "owner");
      const installer = await person(tx);
      // An employee's chat is linked too: the samples (Pix, backups, the journal) are not for them.
      bot.pushUpdate(startUpdate({ chatId: 880_020, code: await codeFor(tx, owner.id, installer.id, bot) }));
      const run = await check(tx, bot, owner.email, true);
      expect(run.steps.at(-1)).toBe("PASS Образцы уведомлений");
      expect(bot.sent.some((m) => m.chatId === 880_020 && /^\[(Exemplo|Образец)\] /.test(m.text))).toBe(
        false,
      );
      const samples = bot.sent.filter((m) => m.text.startsWith("[Exemplo] "));
      expect(samples).toHaveLength(notificationSamples().length);
      expect(samples.every((m) => m.chatId === 880_010)).toBe(true);
      const [entry] = await tx
        .select({ summaryRu: auditEvents.summaryRu })
        .from(auditEvents)
        .where(eq(auditEvents.action, "test_message"))
        .orderBy(desc(auditEvents.seq))
        .limit(1);
      expect(entry.summaryRu).toBe(
        `Образцы уведомлений Telegram: доставлено ${samples.length} из ${samples.length} (заглушка)`,
      );
    }));

  it("with --samples and no owner chat linked, sends no sample and says how to link the owner", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { worker: p } = await team(tx);
      const run = await check(tx, bot, p.email, true);
      expect(run.steps.at(-1)).toBe("FAIL Образцы уведомлений");
      expect(run.details.at(-1)!.detail).toContain("владельца");
      expect(bot.sent.some((m) => /^\[(Exemplo|Образец)\] /.test(m.text))).toBe(false);
    }));

  it("with --link, refuses an unknown e-mail and an inactive person", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      await team(tx);
      expect((await check(tx, bot, "ninguem@test.example")).steps.at(-2)).toBe("FAIL Привязанный чат");
      const former = await person(tx, "inactive");
      const run = await check(tx, bot, former.email);
      expect(run.steps.at(-2)).toBe("FAIL Привязанный чат");
      expect(run.info.join()).not.toContain("t.me");
    }));

  it("when the worker already reads the bot (409), waits for it to link the chat", () =>
    rolledBack(async (tx) => {
      const bot = new TelegramMockAdapter({ log: quiet });
      const { worker: p } = await team(tx);
      const steps: CheckStep[] = [];
      let linkedByWorker = false;
      const result = await runTelegramCheck({
        env: { TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN },
        db: tx,
        // Another program (the running worker) reads the updates: getUpdates answers 409.
        client: {
          provider: "mock",
          getMe: () => bot.getMe(),
          sendMessage: (input) => bot.sendMessage(input),
          getWebhookInfo: () => bot.getWebhookInfo(),
          getUpdates: async () => {
            throw new TelegramError("POLLING_CONFLICT", "Conflict");
          },
        },
        linkEmail: p.email,
        waitMs: 5_000,
        pollSeconds: 0,
        report: (s) => steps.push(s),
        info: () => {},
        sleep: async () => {
          if (linkedByWorker) return;
          linkedByWorker = true;
          await tx.insert(telegramRecipients).values({ kind: "user", userId: p.id, chatId: 880_020 });
        },
      });
      expect(steps.find((s) => s.name === "Привязанный чат")?.status).toBe("PASS");
      expect(result.ok).toBe(true);
      expect(bot.sent.map((m) => m.text)).toEqual([expect.stringContaining("mensagem de teste")]);
    }));
});
