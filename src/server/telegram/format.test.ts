import { describe, expect, it } from "vitest";
import { TelegramError } from "./errors";
import {
  assertBotToken,
  assertMessage,
  deepLinkUrl,
  hashLinkCode,
  LINK_CODE_PATTERN,
  maskChatId,
  newLinkCode,
} from "./format";
import { BOT_TEXTS, botText, localeFromTelegram } from "./texts";
import { FAKE_BOT_TOKEN } from "./testing";

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof TelegramError ? error.code : "other";
  }
  return null;
};

describe("telegram format", () => {
  it("accepts a BotFather token and refuses anything else, without echoing it", () => {
    expect(assertBotToken(` ${FAKE_BOT_TOKEN} `)).toBe(FAKE_BOT_TOKEN);
    for (const bad of [
      "",
      "abc",
      "123:short",
      "abc:AAFakeTokenForTestsOnly_abcdefghijk",
      `${FAKE_BOT_TOKEN} x`,
    ])
      expect(codeOf(() => assertBotToken(bad))).toBe("TOKEN_INVALID");
    try {
      assertBotToken("999999:not-a-token");
    } catch (error) {
      expect((error as Error).message).not.toContain("not-a-token");
    }
  });

  it("makes one-time codes Telegram accepts, stored only as a hash", () => {
    const a = newLinkCode();
    const b = newLinkCode();
    expect(a).not.toBe(b);
    expect(a).toMatch(LINK_CODE_PATTERN);
    expect(a).toHaveLength(32);
    expect(hashLinkCode(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashLinkCode(a)).not.toContain(a);
  });

  it("builds start and startgroup deep links", () => {
    expect(deepLinkUrl("casaprumo_bot", "abc_DEF-1", "user")).toBe(
      "https://t.me/casaprumo_bot?start=abc_DEF-1",
    );
    expect(deepLinkUrl("casaprumo_bot", "abc", "group")).toBe("https://t.me/casaprumo_bot?startgroup=abc");
    expect(codeOf(() => deepLinkUrl("bad name", "abc", "user"))).toBe("NOT_CONFIGURED");
    expect(codeOf(() => deepLinkUrl("casaprumo_bot", "a b", "user"))).toBe("INVALID_INPUT");
  });

  it("masks chat ids and checks message length", () => {
    expect(maskChatId(123456789)).toBe("•••789");
    expect(maskChatId(-1001234567890)).toBe("-•••890");
    expect(assertMessage("oi")).toBe("oi");
    expect(codeOf(() => assertMessage("  "))).toBe("INVALID_INPUT");
    expect(codeOf(() => assertMessage("x".repeat(4097)))).toBe("INVALID_INPUT");
  });

  it("has every bot text in both languages and picks the language from Telegram", () => {
    expect(Object.keys(BOT_TEXTS.ru).sort()).toEqual(Object.keys(BOT_TEXTS["pt-BR"]).sort());
    for (const texts of Object.values(BOT_TEXTS))
      for (const text of Object.values(texts)) expect(text.length).toBeGreaterThan(10);
    expect(localeFromTelegram("ru")).toBe("ru");
    expect(localeFromTelegram("RU-ru")).toBe("ru");
    expect(localeFromTelegram("pt-br")).toBe("pt-BR");
    expect(localeFromTelegram(null)).toBe("pt-BR");
    expect(botText("pt-BR", "testMessage")).toContain("Casa Prumo");
  });
});
