/**
 * Telegram bot (B-30, docs/BACKEND.md §16.2): grammY adapter and its mock
 * behind one interface, the write-only token, deep-link linking and the test
 * message; long polling in the worker and `npm run telegram:check` (B-31).
 * Notification rules and the send queue: src/server/notifications (B-32).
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
export {
  GrammyTelegramAdapter,
  MAX_POLL_TIMEOUT_SECONDS,
  toTelegramError,
  type GrammyAdapterOptions,
} from "./grammy-adapter";
export {
  jsonLog,
  MAX_UPDATE_ATTEMPTS,
  newPollingState,
  pollTelegramOnce,
  runTelegramPolling,
  type PollingLog,
  type PollingState,
  type PollOnceOptions,
  type PollOnceResult,
  type TelegramPollingOptions,
} from "./polling";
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
  STRANGER_JOURNAL_PER_HOUR,
  STRANGER_QUIET_MS,
  strangerChatKey,
  saveBotToken,
  sendTestMessage,
  sendTestMessageFromConsole,
  testBotConnection,
  unlinkTelegramRecipient,
  type BotConnectionTest,
  type LinkedChat,
  type MemberMessageHandler,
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
export {
  parseIncomingMessage,
  parseStartCommand,
  type IncomingMessage,
  type StartCommand,
  type TelegramChatType,
} from "./updates";
export type * from "./types";
