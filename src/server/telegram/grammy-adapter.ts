/**
 * The real bot, through grammY's Bot API client (B-30; the token arrives at
 * B-31). Only `getMe` and `sendMessage` for now: updates are read by the
 * long-polling runner (B-31) or the webhook route (B-38a) and handed to
 * `processTelegramUpdate`. Errors become `TelegramError` codes; Telegram's
 * own description goes to `details` for the log, the token never does
 * (grammY redacts it from its own errors, `sensitiveLogs` stays off).
 */
import { Api, GrammyError, HttpError, type ApiClientOptions } from "grammy";
import { TelegramError } from "./errors";
import { assertBotToken, assertMessage } from "./format";
import type { SendMessageInput, SentMessage, TelegramBotInfo, TelegramClient } from "./types";

export interface GrammyAdapterOptions {
  /** Replaces the HTTP client (tests: a fake Bot API, no network). */
  fetch?: ApiClientOptions["fetch"];
  apiRoot?: string;
  /** Per call; grammY aborts after it. Default 15 s. */
  timeoutSeconds?: number;
}

export class GrammyTelegramAdapter implements TelegramClient {
  readonly provider = "grammy" as const;
  readonly #api: Api;

  constructor(token: string, options: GrammyAdapterOptions = {}) {
    this.#api = new Api(assertBotToken(token), {
      timeoutSeconds: options.timeoutSeconds ?? 15,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.apiRoot ? { apiRoot: options.apiRoot } : {}),
    });
  }

  async getMe(): Promise<TelegramBotInfo> {
    const me = await this.#call("getMe", () => this.#api.getMe());
    if (!me.username) throw new TelegramError("BAD_REQUEST", "Telegram returned a bot without a username");
    return { id: me.id, username: me.username };
  }

  async sendMessage(input: SendMessageInput): Promise<SentMessage> {
    const text = assertMessage(input.text);
    const message = await this.#call("sendMessage", () =>
      this.#api.sendMessage(input.chatId, text, {
        link_preview_options: { is_disabled: true },
        ...(input.silent ? { disable_notification: true } : {}),
      }),
    );
    return { chatId: message.chat.id, messageId: message.message_id };
  }

  async #call<T>(method: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw toTelegramError(method, error);
    }
  }
}

/** Telegram's answer → our code. Exported for the contract tests. */
export function toTelegramError(method: string, error: unknown): TelegramError {
  if (error instanceof TelegramError) return error;
  if (error instanceof GrammyError) {
    const details = { method, telegramCode: error.error_code, description: error.description };
    if (error.error_code === 401 || error.error_code === 404)
      return new TelegramError("UNAUTHORIZED", "Telegram refused the bot token", details);
    if (error.error_code === 403)
      return new TelegramError(
        "CHAT_UNAVAILABLE",
        "The chat blocked the bot or the bot was removed",
        details,
      );
    if (error.error_code === 429)
      return new TelegramError("RATE_LIMITED", "Telegram asks to slow down", {
        ...details,
        retryAfterSeconds: error.parameters?.retry_after ?? null,
      });
    if (error.error_code === 400 && /chat not found/i.test(error.description))
      return new TelegramError("CHAT_UNAVAILABLE", "Telegram does not know this chat", details);
    if (error.error_code >= 500)
      return new TelegramError("TELEGRAM_UNAVAILABLE", "Telegram is not answering properly", details);
    return new TelegramError("BAD_REQUEST", "Telegram refused the request", details);
  }
  if (error instanceof HttpError)
    return new TelegramError("NETWORK", "Telegram could not be reached", { method });
  return new TelegramError("NETWORK", "Telegram call failed", { method });
}
