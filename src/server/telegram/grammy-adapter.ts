/**
 * The real bot, through grammY's Bot API client (B-30; the token arrives at
 * B-31). `getMe` and `sendMessage`; `getUpdates` for the long-polling runner
 * (B-31, polling.ts), which hands each update to `processTelegramUpdate`, and
 * `getWebhookInfo` for `npm run telegram:check`. Errors become `TelegramError` codes; Telegram's
 * own description goes to `details` for the log, the token never does
 * (grammY redacts it from its own errors, `sensitiveLogs` stays off).
 */
import { Api, GrammyError, HttpError, type ApiClientOptions } from "grammy";
import { TelegramError } from "./errors";
import { assertBotToken, assertMessage } from "./format";
import type {
  GetUpdatesInput,
  SendMessageInput,
  SentMessage,
  TelegramBotInfo,
  TelegramClient,
  TelegramUpdate,
  TelegramWebhookInfo,
} from "./types";

/** Longest long-polling wait the adapter asks Telegram for (Bot API allows 50). */
export const MAX_POLL_TIMEOUT_SECONDS = 50;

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
  /** Same bot, with room for the long-polling wait (the normal client aborts after 15 s). */
  readonly #pollApi: Api;

  constructor(token: string, options: GrammyAdapterOptions = {}) {
    const checked = assertBotToken(token);
    const shared = {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.apiRoot ? { apiRoot: options.apiRoot } : {}),
    };
    this.#api = new Api(checked, { timeoutSeconds: options.timeoutSeconds ?? 15, ...shared });
    this.#pollApi = new Api(checked, { timeoutSeconds: MAX_POLL_TIMEOUT_SECONDS + 15, ...shared });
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

  async getUpdates(input: GetUpdatesInput): Promise<TelegramUpdate[]> {
    const timeout = Math.min(Math.max(Math.floor(input.timeoutSeconds), 0), MAX_POLL_TIMEOUT_SECONDS);
    const updates = await this.#call("getUpdates", () =>
      this.#pollApi.getUpdates(
        {
          ...(input.offset !== undefined ? { offset: input.offset } : {}),
          timeout,
          limit: 100,
          // Only what the bot acts on: `/start <code>` in a private chat or a group.
          allowed_updates: ["message"],
        },
        // grammY types its signal with the abort-controller polyfill; Node's own one works at runtime.
        input.signal as Parameters<Api["getUpdates"]>[1],
      ),
    );
    return updates.map((update) => ({ updateId: update.update_id, raw: update }));
  }

  async getWebhookInfo(): Promise<TelegramWebhookInfo> {
    const info = await this.#call("getWebhookInfo", () => this.#api.getWebhookInfo());
    return { url: info.url ? info.url : null, pendingUpdates: info.pending_update_count };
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
    if (error.error_code === 409)
      return new TelegramError(
        "POLLING_CONFLICT",
        "Another program is reading this bot's updates, or a webhook is set",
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
