/**
 * The bot's stand-in while no token exists (owner 15/12/2026: stubs until
 * the real accounts exist). Nothing leaves the machine: every message is kept
 * in memory and written to the log as `[telegram:mock] → •••123: …`, so
 * local runs show what would have been sent. Same contract as the real
 * adapter (contract.test.ts).
 */
import { TelegramError } from "./errors";
import { assertMessage, maskChatId } from "./format";
import type { SendMessageInput, SentMessage, TelegramBotInfo, TelegramClient } from "./types";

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

  /** Tests: the chat behaves as if the person blocked the bot. */
  blockChat(chatId: number): void {
    this.#blocked.add(chatId);
  }
}
