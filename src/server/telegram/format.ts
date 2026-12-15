import { createHash, randomBytes } from "node:crypto";
import { TelegramError } from "./errors";

/** BotFather tokens: `<bot id>:<35 characters>`; a little slack on both parts. */
export const TELEGRAM_TOKEN_PATTERN = /^\d{5,16}:[A-Za-z0-9_-]{30,64}$/;
/** Telegram usernames of bots: 5–32 letters, digits or "_". */
export const BOT_USERNAME_PATTERN = /^[A-Za-z0-9_]{5,32}$/;
/** Deep-link payload allowed by Telegram: up to 64 of A–Z a–z 0–9 _ -. */
export const LINK_CODE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_MESSAGE_LENGTH = 4096;
/** A deep link works for 15 minutes and once. */
export const LINK_TTL_MS = 15 * 60 * 1000;

export function assertBotToken(token: string): string {
  const clean = token.trim();
  if (!TELEGRAM_TOKEN_PATTERN.test(clean))
    throw new TelegramError(
      "TOKEN_INVALID",
      "This is not a bot token from @BotFather (digits, a colon, then 30+ characters)",
    );
  return clean;
}

/** 24 random bytes → 32 URL-safe characters. Shown once, stored only as its hash. */
export function newLinkCode(): string {
  return randomBytes(24).toString("base64url");
}

export function hashLinkCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export function deepLinkUrl(botUsername: string, code: string, kind: "user" | "group"): string {
  if (!BOT_USERNAME_PATTERN.test(botUsername))
    throw new TelegramError("NOT_CONFIGURED", "The bot has no valid username; run «Test connection» first");
  if (!LINK_CODE_PATTERN.test(code)) throw new TelegramError("INVALID_INPUT", "Invalid link code");
  return `https://t.me/${botUsername}?${kind === "group" ? "startgroup" : "start"}=${code}`;
}

/** Chat ids for the log: last three digits only. */
export function maskChatId(chatId: number): string {
  const text = String(chatId);
  return `${text.startsWith("-") ? "-" : ""}•••${text.replace("-", "").slice(-3)}`;
}

export function assertMessage(text: string): string {
  if (text.trim().length === 0 || text.length > MAX_MESSAGE_LENGTH)
    throw new TelegramError("INVALID_INPUT", `A message has 1–${MAX_MESSAGE_LENGTH} characters`);
  return text;
}
