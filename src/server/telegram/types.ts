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

export interface TelegramClient {
  readonly provider: TelegramProviderName;
  getMe(): Promise<TelegramBotInfo>;
  sendMessage(input: SendMessageInput): Promise<SentMessage>;
}

/** Where the bot token in use came from. */
export type TelegramTokenSource = "settings" | "env" | "mock";

export type TelegramDb = DbExecutor;
export type TelegramAuditRecorder = AuditRecorder;
