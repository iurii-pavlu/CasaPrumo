/**
 * Telegram bot contract (B-30, docs/BACKEND.md §16.2). Services talk to
 * Telegram only through `TelegramClient`. Two implementations:
 * `GrammyTelegramAdapter` (Bot API through grammY) and `TelegramMockAdapter`
 * (in memory, logs every message), chosen by `resolveTelegramClient`.
 * Messages are plain text: no Markdown or HTML parse mode, so text from the
 * database can never change the formatting or add links.
 */
import type { AuditRecorder, DbExecutor } from "@/server/audit";

export type TelegramProviderName = "grammy" | "mock";

export interface TelegramBotInfo {
  id: number;
  /** Without "@". */
  username: string;
}

export interface SendMessageInput {
  chatId: number;
  /** Plain text, 1–4096 characters. */
  text: string;
  /** Deliver without sound (digests at night, BACKEND §16.3). */
  silent?: boolean;
}

export interface SentMessage {
  chatId: number;
  messageId: number;
}

/** One incoming update: its id and the untrusted body, read only by `processTelegramUpdate`. */
export interface TelegramUpdate {
  updateId: number;
  raw: unknown;
}

export interface GetUpdatesInput {
  /** Confirms every update below it (Bot API `offset`). */
  offset?: number;
  /** Long-polling wait, 0–50 s. */
  timeoutSeconds: number;
  /** Stops the wait (shutdown). */
  signal?: AbortSignal;
}

export interface TelegramWebhookInfo {
  /** The webhook URL set at Telegram, or null: none set, so long polling works. */
  url: string | null;
  pendingUpdates: number;
}

export interface TelegramClient {
  readonly provider: TelegramProviderName;
  getMe(): Promise<TelegramBotInfo>;
  sendMessage(input: SendMessageInput): Promise<SentMessage>;
  /** Long polling (B-31): messages to the bot since `offset`. */
  getUpdates(input: GetUpdatesInput): Promise<TelegramUpdate[]>;
  /** Whether a webhook is set (it blocks long polling; `npm run telegram:check`). */
  getWebhookInfo(): Promise<TelegramWebhookInfo>;
}

/** Where the bot token in use came from. */
export type TelegramTokenSource = "settings" | "env" | "mock";

export type TelegramDb = DbExecutor;
export type TelegramAuditRecorder = AuditRecorder;
