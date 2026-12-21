/**
 * B-31 without a database: the adapters' getUpdates / getWebhookInfo, the
 * polling loop's handling of Telegram's answers, and the console check's
 * steps up to the database. The linking itself: tests/integration/telegram.
 */
import { describe, expect, it } from "vitest";
import type { TelegramDb } from "./types";
import { runTelegramCheck, type CheckStep } from "./check";
import { TelegramError } from "./errors";
import { GrammyTelegramAdapter, toTelegramError } from "./grammy-adapter";
import { TelegramMockAdapter } from "./mock-adapter";
import { newPollingState, pollTelegramOnce, runTelegramPolling, type PollingLog } from "./polling";
import { FAKE_BOT_TOKEN, fakeBotApi, startUpdate } from "./testing";

const quiet = () => {};

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error instanceof TelegramError ? error.code : `other: ${(error as Error).message}`;
  }
  return null;
}

describe("getUpdates and getWebhookInfo", () => {
  it("grammY: long polling for messages only, with the offset, and the webhook state", async () => {
    const api = fakeBotApi((call) =>
      call.method === "getUpdates"
        ? { ok: true, result: [startUpdate({ chatId: 555, code: "abc" })] }
        : call.method === "getWebhookInfo"
          ? {
              ok: true,
              result: {
                url: "https://x.example/hook",
                has_custom_certificate: false,
                pending_update_count: 2,
              },
            }
          : undefined,
    );
    const client = new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: api.fetch });
    const updates = await client.getUpdates({ offset: 42, timeoutSeconds: 99 });
    expect(updates).toHaveLength(1);
    expect(updates[0].updateId).toBe((updates[0].raw as { update_id: number }).update_id);
    expect(api.calls[0]).toMatchObject({
      method: "getUpdates",
      token: FAKE_BOT_TOKEN,
      payload: { offset: 42, timeout: 50, allowed_updates: ["message"] },
    });
    expect(await client.getWebhookInfo()).toEqual({ url: "https://x.example/hook", pendingUpdates: 2 });
  });

  it("grammY: no webhook reads as null; 409 is a polling conflict", async () => {
    const plain = new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: fakeBotApi().fetch });
    expect(await plain.getWebhookInfo()).toEqual({ url: null, pendingUpdates: 0 });
    expect(await plain.getUpdates({ timeoutSeconds: 0 })).toEqual([]);
    const busy = new GrammyTelegramAdapter(FAKE_BOT_TOKEN, {
      fetch: fakeBotApi(() => ({
        ok: false,
        error_code: 409,
        description: "Conflict: terminated by other getUpdates request",
      })).fetch,
    });
    expect(await codeOf(busy.getUpdates({ timeoutSeconds: 0 }))).toBe("POLLING_CONFLICT");
    expect(toTelegramError("getUpdates", new Error("x")).code).toBe("NETWORK");
  });

  it("mock: returns waiting updates and forgets those below the offset", async () => {
    const mock = new TelegramMockAdapter({ log: quiet });
    mock.pushUpdate({ update_id: 10 });
    mock.pushUpdate({ update_id: 11 });
    expect((await mock.getUpdates({ timeoutSeconds: 0 })).map((u) => u.updateId)).toEqual([10, 11]);
    expect((await mock.getUpdates({ offset: 11, timeoutSeconds: 0 })).map((u) => u.updateId)).toEqual([11]);
    expect(mock.pendingUpdates).toBe(1);
    mock.setWebhook("https://x.example/hook");
    expect(await codeOf(mock.getUpdates({ timeoutSeconds: 0 }))).toBe("POLLING_CONFLICT");
    expect((await mock.getWebhookInfo()).url).toBe("https://x.example/hook");
  });
});

describe("pollTelegramOnce", () => {
  /** A database whose transactions fail, as when PostgreSQL is down. */
  const brokenDb = {
    transaction: async () => {
      throw new Error("connection refused");
    },
  } as unknown as TelegramDb;

  it("ignores updates that are not /start and confirms them", async () => {
    const mock = new TelegramMockAdapter({ log: quiet });
    mock.pushUpdate({ update_id: 5, message: { text: "olá", chat: { id: 1, type: "private" } } });
    const state = newPollingState();
    const result = await pollTelegramOnce(brokenDb, mock, state, { timeoutSeconds: 0 });
    expect(result).toMatchObject({ received: 1, processed: 1, linked: 0, retrying: false });
    expect(state.offset).toBe(6);
  });

  it("keeps a failed update for the next try and skips it after three", async () => {
    const mock = new TelegramMockAdapter({ log: quiet });
    mock.pushUpdate(startUpdate({ chatId: 777, code: "a".repeat(32) }));
    const id = (await mock.getUpdates({ timeoutSeconds: 0 }))[0].updateId;
    const state = newPollingState();
    const lines: string[] = [];
    const log: PollingLog = (level, msg) => lines.push(`${level} ${msg}`);
    expect((await pollTelegramOnce(brokenDb, mock, state, { timeoutSeconds: 0, log })).retrying).toBe(true);
    expect(state.offset).toBeUndefined();
    await pollTelegramOnce(brokenDb, mock, state, { timeoutSeconds: 0, log });
    const third = await pollTelegramOnce(brokenDb, mock, state, { timeoutSeconds: 0, log });
    expect(third).toMatchObject({ skipped: 1, retrying: false });
    expect(state.offset).toBe(id + 1);
    expect(lines.at(-1)).toBe("error telegram update skipped");
    expect(lines.join("\n")).not.toContain("a".repeat(32));
  });
});

describe("runTelegramPolling", () => {
  it("reads nothing without a token and says so once", async () => {
    const mock = new TelegramMockAdapter({ log: quiet });
    const stop = new AbortController();
    const lines: string[] = [];
    let rounds = 0;
    await runTelegramPolling({} as TelegramDb, {
      signal: stop.signal,
      resolveClient: async () => ({ client: mock, source: "mock" }),
      log: (_level, msg) => lines.push(msg),
      sleep: async () => {
        if (++rounds === 3) stop.abort();
      },
    });
    expect(lines).toEqual(["telegram polling off: no bot token (TELEGRAM_BOT_TOKEN or Settings)"]);
  });

  it("waits on a conflict, says it once, and confirms nothing it did not process", async () => {
    const mock = new TelegramMockAdapter({ log: quiet });
    mock.setWebhook("https://x.example/hook");
    const stop = new AbortController();
    const lines: string[] = [];
    let rounds = 0;
    await runTelegramPolling({} as TelegramDb, {
      signal: stop.signal,
      resolveClient: async () => ({ client: mock, source: "env" }),
      log: (level, msg) => lines.push(`${level} ${msg.split(":")[0]}`),
      sleep: async () => {
        if (++rounds === 3) stop.abort();
      },
    });
    expect(lines).toEqual(["info telegram polling on", "warn telegram polling"]);
  });

  it("stops looking for the bot after a refused token until the next refresh", async () => {
    const api = fakeBotApi(() => ({ ok: false, error_code: 401, description: "Unauthorized" }));
    const client = new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: api.fetch });
    const stop = new AbortController();
    const lines: string[] = [];
    let rounds = 0;
    await runTelegramPolling({} as TelegramDb, {
      signal: stop.signal,
      resolveClient: async () => ({ client, source: "env" }),
      log: (_level, msg, extra) => lines.push(`${msg} ${JSON.stringify(extra ?? {})}`),
      sleep: async () => {
        if (++rounds === 2) stop.abort();
      },
    });
    expect(lines).toEqual(['telegram polling: bot not available {"reason":"UNAUTHORIZED"}']);
    expect(lines.join()).not.toContain(FAKE_BOT_TOKEN.split(":")[1]);
  });
});

describe("telegram:check without a database", () => {
  const run = async (env: Record<string, string>, api = fakeBotApi()) => {
    const steps: CheckStep[] = [];
    const result = await runTelegramCheck({
      env,
      db: null,
      dbError: "PostgreSQL не отвечает",
      grammy: { fetch: api.fetch },
      report: (s) => steps.push(s),
    });
    return { result, steps: steps.map((s) => `${s.status} ${s.name}`), details: steps.map((s) => s.detail) };
  };

  it("fails on an empty or malformed token and never prints it", async () => {
    const empty = await run({});
    expect(empty.result.ok).toBe(false);
    expect(empty.steps[0]).toBe("FAIL Токен в .env");
    const bad = await run({ TELEGRAM_BOT_TOKEN: "not-a-token" });
    expect(bad.steps[0]).toBe("FAIL Токен в .env");
    expect(bad.details.join()).not.toContain("not-a-token");
  });

  it("passes the token, Telegram and the webhook, then stops at the database", async () => {
    const { result, steps, details } = await run({ TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN });
    expect(steps).toEqual([
      "PASS Токен в .env",
      "PASS Какой токен использует панель",
      "PASS Связь с Telegram",
      "PASS Webhook не мешает",
      "FAIL База данных",
      "SKIP Привязанный чат",
      "SKIP Тестовое сообщение",
    ]);
    expect(result.ok).toBe(false);
    expect(details.join()).not.toContain(FAKE_BOT_TOKEN);
    expect(details.join()).toContain("••••");
    expect(details[2]).toContain("@casaprumo_test_bot");
  });

  it("explains a refused token and a webhook in the way", async () => {
    const refused = await run(
      { TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN },
      fakeBotApi(() => ({ ok: false, error_code: 401, description: "Unauthorized" })),
    );
    expect(refused.steps[2]).toBe("FAIL Связь с Telegram");
    expect(refused.details[2]).toContain("@BotFather");
    const hooked = await run(
      { TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN },
      fakeBotApi((call) =>
        call.method === "getWebhookInfo"
          ? {
              ok: true,
              result: { url: "https://x.example/h", has_custom_certificate: false, pending_update_count: 0 },
            }
          : undefined,
      ),
    );
    expect(hooked.steps[3]).toBe("FAIL Webhook не мешает");
    expect(hooked.details[3]).toContain("deleteWebhook");
  });
});
