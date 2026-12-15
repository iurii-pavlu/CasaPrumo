/**
 * The same cases on the mock and on the grammY adapter against a fake Bot
 * API (testing.ts). No test reaches the network.
 */
import { describe, expect, it } from "vitest";
import { TelegramError } from "./errors";
import { GrammyTelegramAdapter } from "./grammy-adapter";
import { MOCK_BOT, TelegramMockAdapter } from "./mock-adapter";
import { FAKE_BOT_TOKEN, fakeBotApi, type FakeBotApiAnswer } from "./testing";
import type { TelegramClient } from "./types";

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error instanceof TelegramError ? error.code : `other: ${(error as Error).message}`;
  }
  return null;
}

const quiet = () => {};

const implementations: [string, () => TelegramClient][] = [
  ["mock", () => new TelegramMockAdapter({ log: quiet })],
  ["grammy", () => new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: fakeBotApi().fetch })],
];

describe.each(implementations)("TelegramClient contract: %s", (_name, make) => {
  it("answers getMe with a username", async () => {
    const me = await make().getMe();
    expect(me.username).toMatch(/^[A-Za-z0-9_]{5,32}$/);
    expect(Number.isSafeInteger(me.id)).toBe(true);
  });

  it("sends plain text and returns increasing message ids", async () => {
    const client = make();
    const first = await client.sendMessage({ chatId: 555001, text: "Olá" });
    const second = await client.sendMessage({ chatId: 555001, text: "Olá de novo", silent: true });
    expect(first.chatId).toBe(555001);
    expect(second.messageId).toBeGreaterThan(first.messageId);
  });

  it("refuses an empty or too long message before calling Telegram", async () => {
    expect(await codeOf(make().sendMessage({ chatId: 1, text: "" }))).toBe("INVALID_INPUT");
    expect(await codeOf(make().sendMessage({ chatId: 1, text: "x".repeat(4097) }))).toBe("INVALID_INPUT");
  });
});

describe("TelegramMockAdapter", () => {
  it("logs every message with a masked chat id and keeps it in memory", async () => {
    const lines: string[] = [];
    const mock = new TelegramMockAdapter({ log: (line) => lines.push(line) });
    await mock.sendMessage({ chatId: 123456789, text: "Novo lead: Joana" });
    expect(lines).toEqual(["[telegram:mock] → •••789: Novo lead: Joana"]);
    expect(mock.sent).toMatchObject([{ chatId: 123456789, text: "Novo lead: Joana", silent: false }]);
    expect(await mock.getMe()).toEqual(MOCK_BOT);
  });

  it("can play a chat that blocked the bot", async () => {
    const mock = new TelegramMockAdapter({ log: quiet });
    mock.blockChat(42);
    expect(await codeOf(mock.sendMessage({ chatId: 42, text: "x" }))).toBe("CHAT_UNAVAILABLE");
  });
});

describe("GrammyTelegramAdapter", () => {
  const adapter = (answer?: Parameters<typeof fakeBotApi>[0]) => {
    const api = fakeBotApi(answer);
    return { api, client: new GrammyTelegramAdapter(FAKE_BOT_TOKEN, { fetch: api.fetch }) };
  };

  it("calls the Bot API with the configured token, plain text and no link previews", async () => {
    const { api, client } = adapter();
    await client.sendMessage({ chatId: -1009990001, text: "Teste", silent: true });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({
      method: "sendMessage",
      token: FAKE_BOT_TOKEN,
      payload: {
        chat_id: -1009990001,
        text: "Teste",
        disable_notification: true,
        link_preview_options: { is_disabled: true },
      },
    });
    expect(api.calls[0].payload).not.toHaveProperty("parse_mode");
  });

  it("refuses a malformed token before any call", () => {
    expect(() => new GrammyTelegramAdapter("not-a-token")).toThrow(TelegramError);
  });

  const cases: [string, FakeBotApiAnswer | "network-error", string][] = [
    ["401", { ok: false, error_code: 401, description: "Unauthorized" }, "UNAUTHORIZED"],
    [
      "403",
      { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" },
      "CHAT_UNAVAILABLE",
    ],
    [
      "400 chat not found",
      { ok: false, error_code: 400, description: "Bad Request: chat not found" },
      "CHAT_UNAVAILABLE",
    ],
    [
      "400 other",
      { ok: false, error_code: 400, description: "Bad Request: message text is empty" },
      "BAD_REQUEST",
    ],
    [
      "429",
      {
        ok: false,
        error_code: 429,
        description: "Too Many Requests: retry after 7",
        parameters: { retry_after: 7 },
      },
      "RATE_LIMITED",
    ],
    ["502", { ok: false, error_code: 502, description: "Bad Gateway" }, "TELEGRAM_UNAVAILABLE"],
    ["network", "network-error", "NETWORK"],
  ];
  it.each(cases)("maps Telegram %s to its code, without the token", async (_label, answer, code) => {
    const { client } = adapter(() => answer);
    try {
      await client.sendMessage({ chatId: 1, text: "x" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(TelegramError);
      const e = error as TelegramError;
      expect(e.code).toBe(code);
      const dump = JSON.stringify({ message: e.message, details: e.details, body: e.toBody() });
      expect(dump).not.toContain(FAKE_BOT_TOKEN.split(":")[1]);
      if (code === "RATE_LIMITED") expect(e.details.retryAfterSeconds).toBe(7);
    }
  });
});
