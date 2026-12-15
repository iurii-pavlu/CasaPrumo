/**
 * Telegram bot (B-30, docs/BACKEND.md §16.2): grammY adapter and its mock
 * behind one interface, the write-only token, deep-link linking and the test
 * message. Next: the bot on the owner's PC with long polling (B-31),
 * notification rules and the send queue (B-32).
 */
export {
  readTelegramEnv,
  resolveTelegramClient,
  TELEGRAM_TOKEN_VAR,
  TOKEN_PURPOSE,
  type ResolvedTelegramClient,
  type ResolveTelegramOptions,
} from "./config";
export { TelegramError, type TelegramErrorCode } from "./errors";
export {
  assertBotToken,
  BOT_USERNAME_PATTERN,
  deepLinkUrl,
  hashLinkCode,
  LINK_TTL_MS,
  maskChatId,
  MAX_MESSAGE_LENGTH,
  TELEGRAM_TOKEN_PATTERN,
} from "./format";
export { GrammyTelegramAdapter, toTelegramError, type GrammyAdapterOptions } from "./grammy-adapter";
export {
  MOCK_BOT,
  TelegramMockAdapter,
  type MockSentMessage,
  type TelegramMockOptions,
} from "./mock-adapter";
export {
  createTelegramLink,
  getTelegramSettings,
  LinkRefused,
  linkChatFromStart,
  processTelegramUpdate,
  saveBotToken,
  sendTestMessage,
  testBotConnection,
  unlinkTelegramRecipient,
  type BotConnectionTest,
  type LinkedChat,
  type ProcessedUpdate,
  type ProcessUpdateOptions,
  type SavedBotToken,
  type TelegramLinkInput,
  type TelegramLinkView,
  type TelegramRecipientView,
  type TelegramSettingsView,
  type TestMessageResult,
} from "./service";
export { botText, localeFromTelegram, type BotLocale, type BotTextKey } from "./texts";
export { parseStartCommand, type StartCommand, type TelegramChatType } from "./updates";
export type * from "./types";
