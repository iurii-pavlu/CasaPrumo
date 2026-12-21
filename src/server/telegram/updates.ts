/**
 * Reads the updates the bot acts on: `/start <code>` from a deep link (B-30),
 * and since B-31 any other message, for the whitelist. A private chat sends `/start CODE`; adding the bot to a group
 * through a `startgroup` link sends `/start@BotName CODE`. Anything else is
 * ignored. The update is untrusted input (BACKEND §11): checked field by
 * field, never passed on as a whole.
 */
import { LINK_CODE_PATTERN } from "./format";

export type TelegramChatType = "private" | "group" | "supergroup" | "channel";

export interface StartCommand {
  chatId: number;
  chatType: TelegramChatType;
  /** Group title, if any. */
  chatTitle: string | null;
  /** The sender's @username (without "@"), if any. */
  fromUsername: string | null;
  /** The sender's Telegram app language, e.g. "ru" or "pt-br". */
  languageCode: string | null;
  /** The deep-link payload; null for a bare `/start`, "" for a payload that cannot be one of our codes. */
  code: string | null;
}

const CHAT_TYPES = new Set<TelegramChatType>(["private", "group", "supergroup", "channel"]);
const START = /^\/start(?:@([A-Za-z0-9_]{5,32}))?(?:\s+(\S+))?\s*$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const shortText = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;

/**
 * The `/start` command of an update, or null. `botUsername`, when given,
 * makes `/start@OtherBot` in a group count as not ours.
 */
export function parseStartCommand(update: unknown, botUsername?: string | null): StartCommand | null {
  if (!isRecord(update)) return null;
  const message = update.message;
  if (!isRecord(message) || typeof message.text !== "string") return null;
  const chat = message.chat;
  if (!isRecord(chat) || !Number.isSafeInteger(chat.id) || !CHAT_TYPES.has(chat.type as TelegramChatType))
    return null;
  const match = START.exec(message.text.trim());
  if (!match) return null;
  const [, addressedTo, payload] = match;
  if (addressedTo && botUsername && addressedTo.toLowerCase() !== botUsername.toLowerCase()) return null;
  const from = isRecord(message.from) ? message.from : {};
  return {
    chatId: chat.id as number,
    chatType: chat.type as TelegramChatType,
    chatTitle: shortText(chat.title, 128),
    fromUsername: shortText(from.username, 32),
    languageCode: shortText(from.language_code, 16),
    // A payload outside Telegram's alphabet cannot be one of our codes.
    code: payload && LINK_CODE_PATTERN.test(payload) ? payload : payload ? "" : null,
  };
}

export interface IncomingMessage {
  chatId: number;
  chatType: TelegramChatType;
  languageCode: string | null;
  /** Up to 4096 characters of text, or null for a photo, sticker, voice… */
  text: string | null;
}

/**
 * Any other message to the bot (B-31 whitelist; phase E reads `text`). Only `message` updates
 * count; a message sent by a bot or in a channel is ignored (null).
 */
export function parseIncomingMessage(update: unknown): IncomingMessage | null {
  if (!isRecord(update)) return null;
  const message = update.message;
  if (!isRecord(message)) return null;
  const chat = message.chat;
  if (!isRecord(chat) || !Number.isSafeInteger(chat.id) || !CHAT_TYPES.has(chat.type as TelegramChatType))
    return null;
  if (chat.type === "channel") return null;
  const from = isRecord(message.from) ? message.from : null;
  if (!from || from.is_bot === true) return null;
  return {
    chatId: chat.id as number,
    chatType: chat.type as TelegramChatType,
    languageCode: shortText(from.language_code, 16),
    text: shortText(message.text, 4096),
  };
}
