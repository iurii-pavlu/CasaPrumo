/**
 * Test helpers (B-30): Telegram updates as the Bot API sends them, and a fake
 * Bot API for the grammY adapter, so no test reaches the network. Invented
 * ids and names only.
 */
import type { GrammyAdapterOptions } from "./grammy-adapter";

export interface StartUpdateInput {
  chatId: number;
  /** The deep-link payload; omit for a bare /start. */
  code?: string;
  chatType?: "private" | "group" | "supergroup" | "channel";
  chatTitle?: string;
  username?: string;
  languageCode?: string;
  /** For groups: `/start@<bot>`. */
  botUsername?: string;
}

let updateId = 100_000;

/** An update as Telegram sends it for `/start <code>` (private chat) or `/start@bot <code>` (group). */
export function startUpdate(input: StartUpdateInput): Record<string, unknown> {
  const chatType = input.chatType ?? "private";
  const command = `/start${input.botUsername ? `@${input.botUsername}` : ""}${input.code ? ` ${input.code}` : ""}`;
  return {
    update_id: updateId++,
    message: {
      message_id: 1,
      date: 1_765_000_000,
      text: command,
      entities: [{ type: "bot_command", offset: 0, length: command.split(" ")[0].length }],
      chat:
        chatType === "private"
          ? { id: input.chatId, type: "private", first_name: "Teste", username: input.username }
          : { id: input.chatId, type: chatType, title: input.chatTitle ?? "Equipe Teste" },
      from: {
        id: Math.abs(input.chatId),
        is_bot: false,
        first_name: "Teste",
        ...(input.username ? { username: input.username } : {}),
        ...(input.languageCode ? { language_code: input.languageCode } : {}),
      },
    },
  };
}

export interface FakeBotApiCall {
  method: string;
  /** The token as it appeared in the URL path; tests check it is the one configured. */
  token: string;
  payload: Record<string, unknown>;
}

export type FakeBotApiAnswer =
  | { ok: true; result: unknown }
  | { ok: false; error_code: number; description: string; parameters?: { retry_after?: number } };

/**
 * A Bot API in memory: answers `getMe`, `sendMessage`, `getUpdates` (nothing
 * waiting) and `getWebhookInfo` (none set) like Telegram, or
 * with what `answer` returns for a call. Pass `fake.fetch` to the adapter.
 */
export function fakeBotApi(
  answer?: (call: FakeBotApiCall) => FakeBotApiAnswer | "network-error" | undefined,
) {
  const calls: FakeBotApiCall[] = [];
  let messageId = 1;
  const fetch = (async (url: string | URL, init?: { body?: unknown }) => {
    const match = /\/bot([^/]+)\/(\w+)$/.exec(String(url));
    if (!match) throw new Error(`fake Bot API: unexpected URL`);
    const [, token, method] = match;
    const payload = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const call = { method, token, payload };
    calls.push(call);
    const custom = answer?.(call);
    if (custom === "network-error") throw new Error("connect ECONNREFUSED");
    const body: FakeBotApiAnswer =
      custom ??
      (method === "getMe"
        ? {
            ok: true,
            result: {
              id: 7_000_000_002,
              is_bot: true,
              first_name: "Casa Prumo",
              username: "casaprumo_test_bot",
            },
          }
        : method === "sendMessage"
          ? {
              ok: true,
              result: {
                message_id: messageId++,
                date: 1_765_000_000,
                chat: { id: payload.chat_id, type: Number(payload.chat_id) < 0 ? "group" : "private" },
                text: payload.text,
              },
            }
          : method === "getUpdates"
            ? { ok: true, result: [] }
            : method === "getWebhookInfo"
              ? { ok: true, result: { url: "", has_custom_certificate: false, pending_update_count: 0 } }
              : { ok: false, error_code: 404, description: "Not Found: method not found" });
    return new Response(JSON.stringify(body), {
      status: body.ok ? 200 : body.error_code,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as NonNullable<GrammyAdapterOptions["fetch"]>;
  return { calls, fetch };
}

/** A well-formed, invented bot token (never a real one). */
export const FAKE_BOT_TOKEN = "123456789:AAFakeTokenForTestsOnly_abcdefghijk";
