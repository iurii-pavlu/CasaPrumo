/**
 * The bot's stand-in while no token exists (owner 15/12/2026: stubs until
 * the real accounts exist). Nothing leaves the machine: every message is kept
 * in memory and written to the log as `[telegram:mock] → •••123: …`, so
 * local runs show what would have been sent. Same contract as the real
 * adapter (contract.test.ts).
 */
import { TelegramError } from "./errors";
import { assertMessage, maskChatId } from "./format";
import type {
  GetUpdatesInput,
  SendMessageInput,
  SentMessage,
  TelegramBotInfo,
  TelegramClient,
  TelegramUpdate,
  TelegramWebhookInfo,
} from "./types";

export const MOCK_BOT: TelegramBotInfo = { id: 7_000_000_001, username: "casaprumo_mock_bot" };

export interface MockSentMessage extends SentMessage {
  text: string;
  silent: boolean;
  at: Date;
}

export interface TelegramMockOptions {
  /** Where the mock writes what it "sends". Default: console.info. */
  log?: (line: string) => void;
  now?: () => Date;
}

export class TelegramMockAdapter implements TelegramClient {
  readonly provider = "mock" as const;
  readonly sent: MockSentMessage[] = [];
  readonly #blocked = new Set<number>();
  /** Updates waiting to be read with getUpdates (tests: `pushUpdate`). */
  readonly #updates: TelegramUpdate[] = [];
  #webhookUrl: string | null = null;
  readonly #log: (line: string) => void;
  readonly #now: () => Date;
  #nextId = 1;

  constructor(options: TelegramMockOptions = {}) {
    this.#log = options.log ?? ((line) => console.info(line));
    this.#now = options.now ?? (() => new Date());
  }

  async getMe(): Promise<TelegramBotInfo> {
    return { ...MOCK_BOT };
  }

  async sendMessage(input: SendMessageInput): Promise<SentMessage> {
    const text = assertMessage(input.text);
    if (this.#blocked.has(input.chatId))
      throw new TelegramError("CHAT_UNAVAILABLE", "The chat blocked the bot or the bot was removed", {
        method: "sendMessage",
        telegramCode: 403,
      });
    const message: MockSentMessage = {
      chatId: input.chatId,
      messageId: this.#nextId++,
      text,
      silent: input.silent ?? false,
      at: this.#now(),
    };
    this.sent.push(message);
    const preview = text.length > 200 ? `${text.slice(0, 200)}…` : text;
    this.#log(
      `[telegram:mock] → ${maskChatId(input.chatId)}${message.silent ? " (silent)" : ""}: ${preview}`,
    );
    return { chatId: message.chatId, messageId: message.messageId };
  }

  /**
   * Like Telegram: returns the waiting updates from `offset` on and forgets
   * the ones below it. Never waits: with nothing waiting it answers [] at
   * once (after a short pause, so a polling loop cannot spin).
   */
  async getUpdates(input: GetUpdatesInput): Promise<TelegramUpdate[]> {
    if (this.#webhookUrl)
      throw new TelegramError("POLLING_CONFLICT", "A webhook is set", {
        method: "getUpdates",
        telegramCode: 409,
      });
    if (input.offset !== undefined) {
      const keep = this.#updates.filter((u) => u.updateId >= input.offset!);
      this.#updates.splice(0, this.#updates.length, ...keep);
    }
    if (this.#updates.length === 0 && input.timeoutSeconds > 0)
      await new Promise((resolve) => setTimeout(resolve, 10));
    return this.#updates.slice(0, 100).map((u) => ({ ...u }));
  }

  async getWebhookInfo(): Promise<TelegramWebhookInfo> {
    return { url: this.#webhookUrl, pendingUpdates: this.#updates.length };
  }

  /** Tests: an update arrives from Telegram (`raw` as the Bot API sends it, with `update_id`). */
  pushUpdate(raw: Record<string, unknown>): void {
    const updateId = Number(raw.update_id);
    if (!Number.isSafeInteger(updateId)) throw new Error("mock update without update_id");
    this.#updates.push({ updateId, raw });
  }

  /** Updates not yet confirmed with an offset. */
  get pendingUpdates(): number {
    return this.#updates.length;
  }

  /** Tests: a webhook is set at Telegram, so getUpdates answers 409. */
  setWebhook(url: string | null): void {
    this.#webhookUrl = url;
  }

  /** Tests: the chat behaves as if the person blocked the bot. */
  blockChat(chatId: number): void {
    this.#blocked.add(chatId);
  }
}
