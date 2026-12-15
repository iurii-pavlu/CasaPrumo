import { describe, expect, it } from "vitest";
import { readTelegramEnv } from "./config";
import { TelegramError } from "./errors";
import { FAKE_BOT_TOKEN } from "./testing";

describe("readTelegramEnv", () => {
  it("is empty without TELEGRAM_BOT_TOKEN (the mock runs)", () => {
    expect(readTelegramEnv({})).toEqual({ token: null });
    expect(readTelegramEnv({ TELEGRAM_BOT_TOKEN: "  " })).toEqual({ token: null });
  });

  it("takes a well-formed token", () => {
    expect(readTelegramEnv({ TELEGRAM_BOT_TOKEN: ` ${FAKE_BOT_TOKEN}\n` })).toEqual({
      token: FAKE_BOT_TOKEN,
    });
  });

  it("stops on a malformed token without echoing it", () => {
    try {
      readTelegramEnv({ TELEGRAM_BOT_TOKEN: "12345:typo-in-token" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(TelegramError);
      expect((error as TelegramError).code).toBe("CONFIG_INVALID");
      expect((error as Error).message).not.toContain("typo-in-token");
    }
  });
});
