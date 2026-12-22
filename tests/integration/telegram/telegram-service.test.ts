import { randomBytes } from "node:crypto";
import { and, asc, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { auditEvents, telegramBot, telegramLinks, telegramRecipients, users } from "@/db/schema";
import { systemContext, withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import {
  createTelegramLink,
  getTelegramSettings,
  GrammyTelegramAdapter,
  LINK_TTL_MS,
  MOCK_BOT,
  processTelegramUpdate,
  resolveTelegramClient,
  saveBotToken,
  sendTestMessage,
  TelegramError,
  TelegramMockAdapter,
  testBotConnection,
  unlinkTelegramRecipient,
} from "@/server/telegram";
import { FAKE_BOT_TOKEN, fakeBotApi, startUpdate } from "@/server/telegram/testing";
import { SecretError } from "@/server/secrets";
import { appDatabaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";

// B-30, docs/BACKEND.md §16.2, on a real PostgreSQL as the app's own login. Every test runs in
// a transaction that is rolled back; Telegram is the mock or a fake Bot API, never the network.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const masterKey = randomBytes(32);
const env = { SECRETS_MASTER_KEY: masterKey.toString("hex") };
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

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof TelegramError || error instanceof SecretError) return error.code;
    return `other: ${(error as Error).message}`;
  }
  return null;
}

async function people(tx: DbExecutor) {
  const tag = randomBytes(4).toString("hex");
  // The test marks its fixture rows as the server's (S5b: unmarked app writes to users are refused).
  await setRowScope(tx, systemScope);
  const add = async (
    name: string,
    role: "owner" | "installer" | "manager",
    locale: "ru" | "pt-BR",
    status = "active",
  ) => {
    const [row] = await tx
      .insert(users)
      .values({
        name,
        email: `${name.toLowerCase().replace(/\W/g, "")}.${tag}@test.example`,
        role,
        locale,
        status: status as "active",
      })
      .returning({ id: users.id });
    return row.id;
  };
  return {
    owner: await add("Dono Teste", "owner", "ru"),
    installer: await add("Mestre Teste", "installer", "pt-BR"),
    manager: await add("Gerente Teste", "manager", "ru"),
    former: await add("Ex Mestre", "installer", "pt-BR", "inactive"),
  };
}

/** Journal entries of this transaction for a Telegram entity type. */
async function journal(tx: DbExecutor, entityType: string) {
  return (
    tx
      .select({
        action: auditEvents.action,
        summaryRu: auditEvents.summaryRu,
        diff: auditEvents.diff,
        result: auditEvents.result,
      })
      .from(auditEvents)
      .where(and(eq(auditEvents.entityType, entityType), sql`${auditEvents.occurredAt} >= now()`))
      // In journal order: without it PostgreSQL may return the rows in any order.
      .orderBy(asc(auditEvents.seq))
  );
}

/** Makes a deep link as `actorId` and returns its code, read back from the URL. */
async function linkCode(
  tx: DbExecutor,
  actorId: string,
  input: Parameters<typeof createTelegramLink>[3],
  at = new Date(),
) {
  const link = await withAudit(tx, ctx, (inner, audit) =>
    createTelegramLink(inner, audit, actorId, input, new TelegramMockAdapter({ log: quiet }), at),
  );
  return { link, code: new URL(link.url).searchParams.get(input.kind === "group" ? "startgroup" : "start")! };
}

describe("bot token (write-only)", () => {
  it("is stored encrypted, shown as ••••last4, journalled without the token, and used by the client", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const saved = await withAudit(tx, ctx, (inner, audit) =>
        saveBotToken(inner, audit, p.owner, { token: ` ${FAKE_BOT_TOKEN} ` }, masterKey),
      );
      expect(saved).toEqual({ tokenMasked: `••••${FAKE_BOT_TOKEN.slice(-4)}`, status: "not_tested" });

      const [row] = await tx.select().from(telegramBot);
      expect(row.tokenEnc.startsWith("v1:")).toBe(true);
      expect(row.tokenEnc).not.toContain(FAKE_BOT_TOKEN.split(":")[1]);
      const entries = await journal(tx, "telegram_bot");
      expect(entries).toHaveLength(1);
      expect(entries[0].action).toBe("create");
      expect(JSON.stringify(entries)).not.toContain(FAKE_BOT_TOKEN.split(":")[1]);

      const view = await getTelegramSettings(tx, p.owner, "settings");
      expect(view.tokenMasked).toBe(saved.tokenMasked);
      expect(JSON.stringify(view)).not.toContain(FAKE_BOT_TOKEN.split(":")[1]);

      const api = fakeBotApi();
      const resolved = await resolveTelegramClient(tx, { env, grammy: { fetch: api.fetch } });
      expect(resolved.source).toBe("settings");
      expect(resolved.client).toBeInstanceOf(GrammyTelegramAdapter);
      await resolved.client.getMe();
      expect(api.calls[0].token).toBe(FAKE_BOT_TOKEN);
    }));

  it("is refused from anyone but the owner, and when malformed", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const save = (actor: string, token: string) =>
        withAudit(tx, ctx, (inner, audit) => saveBotToken(inner, audit, actor, { token }, masterKey));
      expect(await codeOf(save(p.manager, FAKE_BOT_TOKEN))).toBe("FORBIDDEN");
      expect(await codeOf(save(p.owner, "12345:short"))).toBe("TOKEN_INVALID");
      expect(await tx.select().from(telegramBot)).toHaveLength(0);
    }));

  it("is replaced by typing a new one, which resets the test result", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const save = (token: string) =>
        withAudit(tx, ctx, (inner, audit) => saveBotToken(inner, audit, p.owner, { token }, masterKey));
      await save(FAKE_BOT_TOKEN);
      const api = fakeBotApi();
      await withAudit(tx, ctx, async (inner, audit) =>
        testBotConnection(
          inner,
          audit,
          p.owner,
          new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: api.fetch }),
          "settings",
        ),
      );
      expect((await tx.select().from(telegramBot))[0]).toMatchObject({
        status: "ok",
        botUsername: "casaprumo_test_bot",
      });
      const second = "987654321:BBAnotherFakeTokenForTests_zyxwvu";
      await save(second);
      const rows = await tx.select().from(telegramBot);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "not_tested", botUsername: null, tokenLast4: "xwvu" });
      expect((await journal(tx, "telegram_bot")).map((e) => e.action)).toEqual(["create", "test", "update"]);
    }));

  it("records a failed test with its code", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      await withAudit(tx, ctx, (inner, audit) =>
        saveBotToken(inner, audit, p.owner, { token: FAKE_BOT_TOKEN }, masterKey),
      );
      const api = fakeBotApi(() => ({ ok: false, error_code: 401, description: "Unauthorized" }));
      const result = await withAudit(tx, ctx, (inner, audit) =>
        testBotConnection(
          inner,
          audit,
          p.owner,
          new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: api.fetch }),
          "settings",
        ),
      );
      expect(result).toMatchObject({ ok: false, errorCode: "UNAUTHORIZED" });
      expect((await tx.select().from(telegramBot))[0]).toMatchObject({
        status: "error",
        lastErrorCode: "UNAUTHORIZED",
      });
      const [entry] = (await journal(tx, "telegram_bot")).filter((e) => e.action === "test");
      expect(entry.result).toBe("error");
    }));
});

describe("resolveTelegramClient", () => {
  it("uses TELEGRAM_BOT_TOKEN without a saved token, else the mock", () =>
    rolledBack(async (tx) => {
      expect((await resolveTelegramClient(tx, { env: { TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN } })).source).toBe(
        "env",
      );
      const mock = await resolveTelegramClient(tx, { env: {}, mock: { log: quiet } });
      expect(mock.source).toBe("mock");
      expect(mock.client).toBeInstanceOf(TelegramMockAdapter);
    }));

  it("refuses a saved token without its master key", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      await withAudit(tx, ctx, (inner, audit) =>
        saveBotToken(inner, audit, p.owner, { token: FAKE_BOT_TOKEN }, masterKey),
      );
      expect(await codeOf(resolveTelegramClient(tx, { env: {} }))).toBe("MASTER_KEY_MISSING");
      const other = { SECRETS_MASTER_KEY: randomBytes(32).toString("hex") };
      expect(await codeOf(resolveTelegramClient(tx, { env: other }))).toBe("SECRET_UNREADABLE");
    }));
});

describe("deep-link linking (mock)", () => {
  it("links a person's private chat once, answers in their language and journals it", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const { link, code } = await linkCode(tx, p.owner, { kind: "user", userId: p.installer });
      expect(link.url).toMatch(new RegExp(`^https://t\\.me/${MOCK_BOT.username}\\?start=[A-Za-z0-9_-]{32}$`));
      const [stored] = await tx.select().from(telegramLinks);
      expect(stored.codeHash).not.toBe(code);

      const bot = new TelegramMockAdapter({ log: quiet });
      const update = startUpdate({ chatId: 555_001, code, username: "mestre_teste", languageCode: "ru" });
      const first = await processTelegramUpdate(tx, bot, update);
      expect(first).toMatchObject({
        handled: true,
        refused: null,
        replySent: true,
        linked: { kind: "user", userId: p.installer },
      });
      // The person's language (pt-BR), not the Telegram app's (ru).
      expect(bot.sent[0]).toMatchObject({ chatId: 555_001, text: expect.stringContaining("Pronto") });

      const recipients = await tx.select().from(telegramRecipients);
      expect(recipients).toMatchObject([
        { kind: "user", userId: p.installer, chatId: 555_001, title: "@mestre_teste", unlinkedAt: null },
      ]);
      expect((await tx.select().from(telegramLinks))[0].usedAt).not.toBeNull();
      const entries = await journal(tx, "telegram_recipient");
      expect(entries).toHaveLength(1);
      expect(JSON.stringify(entries)).not.toContain("555001");

      // B-31: the same /start read again (polling after a restart, a second tap) is confirmed
      // again and writes nothing; the used code opened in another chat is refused.
      const again = await processTelegramUpdate(tx, bot, update);
      expect(again).toMatchObject({ handled: true, linked: null, refused: null, repeat: true });
      expect(bot.sent[1]).toMatchObject({ chatId: 555_001, text: expect.stringContaining("Pronto") });
      const elsewhere = await processTelegramUpdate(tx, bot, { ...startUpdate({ chatId: 555_002, code }) });
      expect(elsewhere).toMatchObject({ handled: true, linked: null, refused: "linkInvalid", repeat: false });
      expect(await tx.select().from(telegramRecipients)).toHaveLength(1);
      expect(await journal(tx, "telegram_recipient")).toHaveLength(1);

      const view = await getTelegramSettings(tx, p.owner, "mock");
      expect(view.recipients).toMatchObject([
        { kind: "user", userName: "Mestre Teste", title: "@mestre_teste" },
      ]);
      expect(JSON.stringify(view)).not.toContain("555001");
    }));

  it("refuses an expired link, a link in the wrong chat and a bare /start, writing nothing", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const bot = new TelegramMockAdapter({ log: quiet });
      const past = new Date(Date.now() - LINK_TTL_MS - 60_000);
      const { code: expired } = await linkCode(tx, p.owner, { kind: "user", userId: p.manager }, past);
      expect((await processTelegramUpdate(tx, bot, startUpdate({ chatId: 1, code: expired }))).refused).toBe(
        "linkInvalid",
      );

      const { code: personal } = await linkCode(tx, p.owner, { kind: "user", userId: p.manager });
      const inGroup = startUpdate({ chatId: -100_777, chatType: "group", code: personal });
      expect((await processTelegramUpdate(tx, bot, inGroup)).refused).toBe("privateChatOnly");
      expect(bot.sent.at(-1)?.text).toContain("личном чате"); // the manager's language

      const { code: group } = await linkCode(tx, p.owner, { kind: "group" });
      expect((await processTelegramUpdate(tx, bot, startUpdate({ chatId: 2, code: group }))).refused).toBe(
        "groupChatOnly",
      );

      expect((await processTelegramUpdate(tx, bot, startUpdate({ chatId: 3 }))).refused).toBe(
        "startWithoutCode",
      );
      expect(
        (await processTelegramUpdate(tx, bot, startUpdate({ chatId: 3, code: "unknown-code" }))).refused,
      ).toBe("linkInvalid");
      expect(
        await processTelegramUpdate(tx, bot, { message: { text: "oi", chat: { id: 3, type: "private" } } }),
      ).toMatchObject({
        handled: false,
      });

      expect(await tx.select().from(telegramRecipients)).toHaveLength(0);
      expect(await journal(tx, "telegram_recipient")).toHaveLength(0);
      // Both codes are still usable in the right chat.
      expect(
        (await processTelegramUpdate(tx, bot, startUpdate({ chatId: 4, code: personal }))).linked,
      ).not.toBeNull();
    }));

  it("keeps one chat per person and one person per chat", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const bot = new TelegramMockAdapter({ log: quiet });
      const link = async (userId: string, chatId: number) => {
        const { code } = await linkCode(tx, p.owner, { kind: "user", userId });
        return (await processTelegramUpdate(tx, bot, startUpdate({ chatId, code }))).linked!;
      };
      const old = await link(p.installer, 600_001);
      const moved = await link(p.installer, 600_002);
      const taken = await link(p.manager, 600_002);
      const active = await tx
        .select()
        .from(telegramRecipients)
        .where(sql`${telegramRecipients.unlinkedAt} is null`);
      expect(active.map((r) => r.id)).toEqual([taken.recipientId]);
      expect(new Set([old.recipientId, moved.recipientId]).has(taken.recipientId)).toBe(false);
    }));

  it("links the team group with a startgroup link, one group at a time", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const bot = new TelegramMockAdapter({ log: quiet });
      for (const chatId of [-1_009_990_001, -1_009_990_002]) {
        const { link, code } = await linkCode(tx, p.owner, { kind: "group" });
        expect(link.url).toContain("?startgroup=");
        const update = startUpdate({
          chatId,
          chatType: "supergroup",
          chatTitle: "Equipe",
          code,
          botUsername: MOCK_BOT.username,
        });
        const done = await processTelegramUpdate(tx, bot, update, { botUsername: MOCK_BOT.username });
        expect(done.linked).toMatchObject({ kind: "group", userId: null });
      }
      const active = await tx
        .select()
        .from(telegramRecipients)
        .where(sql`${telegramRecipients.unlinkedAt} is null`);
      expect(active).toMatchObject([{ kind: "group", chatId: -1_009_990_002, title: "Equipe" }]);
    }));

  it("only the owner makes links (whitelist, B-31); inactive people get no link", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const bot = new TelegramMockAdapter({ log: quiet });
      const make = (actor: string, input: Parameters<typeof createTelegramLink>[3]) =>
        withAudit(tx, ctx, (inner, audit) => createTelegramLink(inner, audit, actor, input, bot));
      expect(await codeOf(make(p.installer, { kind: "user", userId: p.manager }))).toBe("FORBIDDEN");
      expect(await codeOf(make(p.installer, { kind: "user", userId: p.installer }))).toBe("FORBIDDEN");
      expect(await codeOf(make(p.manager, { kind: "group" }))).toBe("FORBIDDEN");
      expect(await codeOf(make(p.former, { kind: "user", userId: p.former }))).toBe("FORBIDDEN");
      expect(await codeOf(make(p.owner, { kind: "user", userId: p.former }))).toBe("USER_NOT_FOUND");
      expect(await codeOf(make(p.owner, { kind: "user", userId: "not-a-uuid" }))).toBe("USER_NOT_FOUND");
      expect(await tx.select().from(telegramLinks)).toHaveLength(0);
    }));
});

describe("test message and unlink", () => {
  it("sends the test to every linked chat in its language and reports a blocked one", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const bot = new TelegramMockAdapter({ log: quiet });
      const send = (actor: string, input = {}) =>
        withAudit(tx, ctx, (inner, audit) => sendTestMessage(inner, audit, actor, bot, input));
      expect(await codeOf(send(p.owner))).toBe("NO_RECIPIENTS");

      for (const [userId, chatId] of [
        [p.owner, 700_001],
        [p.installer, 700_002],
      ] as const) {
        const { code } = await linkCode(tx, p.owner, { kind: "user", userId });
        await processTelegramUpdate(tx, bot, startUpdate({ chatId, code }));
      }
      bot.sent.length = 0;
      bot.blockChat(700_002);
      expect(await codeOf(send(p.manager))).toBe("FORBIDDEN");
      const results = await send(p.owner);
      expect(results.map((r) => [r.ok, r.errorCode])).toEqual([
        [true, null],
        [false, "CHAT_UNAVAILABLE"],
      ]);
      expect(bot.sent).toMatchObject([{ chatId: 700_001, text: expect.stringContaining("тестовое") }]);
      const [entry] = (await journal(tx, "telegram_bot")).filter((e) => e.action === "test_message");
      expect(entry.summaryRu).toContain("1 из 2");
    }));

  it("unlinks: a person their own chat, the owner anyone's", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const bot = new TelegramMockAdapter({ log: quiet });
      const linked: string[] = [];
      for (const [userId, chatId] of [
        [p.installer, 800_001],
        [p.manager, 800_002],
      ] as const) {
        const { code } = await linkCode(tx, p.owner, { kind: "user", userId });
        linked.push(
          (await processTelegramUpdate(tx, bot, startUpdate({ chatId, code }))).linked!.recipientId,
        );
      }
      const unlink = (actor: string, id: string) =>
        withAudit(tx, ctx, (inner, audit) => unlinkTelegramRecipient(inner, audit, actor, id));
      expect(await codeOf(unlink(p.installer, linked[1]))).toBe("FORBIDDEN");
      await unlink(p.installer, linked[0]);
      await unlink(p.owner, linked[1]);
      expect(await codeOf(unlink(p.owner, linked[1]))).toBe("RECIPIENT_NOT_FOUND");
      const rows = await tx.select().from(telegramRecipients);
      expect(rows.every((r) => r.unlinkedAt !== null)).toBe(true);
      expect(rows.find((r) => r.id === linked[0])?.unlinkedBy).toBe(p.installer);
      expect((await journal(tx, "telegram_recipient")).filter((e) => e.action === "delete")).toHaveLength(2);
    }));
});

describe("webhook context", () => {
  it("journals a link made from an update as the webhook", () =>
    rolledBack(async (tx) => {
      const p = await people(tx);
      const { code } = await linkCode(tx, p.owner, { kind: "user", userId: p.manager });
      await processTelegramUpdate(
        tx,
        new TelegramMockAdapter({ log: quiet }),
        startUpdate({ chatId: 900_001, code }),
        {
          context: systemContext("webhook"),
        },
      );
      const [entry] = await tx
        .select({ actorType: auditEvents.actorType, channel: auditEvents.channel })
        .from(auditEvents)
        .where(
          and(eq(auditEvents.entityType, "telegram_recipient"), sql`${auditEvents.occurredAt} >= now()`),
        );
      expect(entry).toEqual({ actorType: "webhook", channel: "webhook" });
    }));
});
