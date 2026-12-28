/** One call to one model: its highest price before it is sent, its answer and real price after (H-02). */
import { AiEngineError } from "@/server/ai-engines/errors";
import { askJson } from "@/server/ai-engines/json";
import type { AiRequest, AiTransport } from "@/server/ai-engines/transport";
import { anthropicMessages } from "./anthropic-messages";
import { openAiChat } from "./openai-chat";
import { openAiResponses } from "./openai-responses";
import {
  modelKey,
  type ChatAccess,
  type ChatAdapter,
  type ChatApiType,
  type ChatPrices,
  type ChatReply,
  type ChatRequest,
  type ChatUsage,
} from "./types";

export const chatAdapters: Record<ChatApiType, ChatAdapter> = {
  openai_chat: openAiChat,
  openai_responses: openAiResponses,
  anthropic_messages: anthropicMessages,
};

/** UNVERIFIED: what a provider adds to a request by itself (roles, the tools' preamble), as an upper guess. */
const HIDDEN_INPUT_TOKENS = 2_000;

/** In millionths of a US dollar, rounded up: US cents per million tokens ÷ 100 = micros per token. */
export function chatCostUsdMicros(prices: ChatPrices, usage: ChatUsage): number {
  const cached = prices.cachedInputCentsPerMtok ?? prices.inputCentsPerMtok;
  return Math.ceil(
    (usage.inputTokens * prices.inputCentsPerMtok +
      usage.cachedInputTokens * cached +
      usage.outputTokens * prices.outputCentsPerMtok) /
      100,
  );
}

/**
 * The most a request can cost. A token is at least one byte of text, so the request's own size bounds
 * its tokens whatever the language or the provider's tokenizer; the real price is some times lower and
 * takes this one's place as soon as the answer is there.
 */
export function ceilingUsdMicros(prices: ChatPrices, request: AiRequest, maxOutputTokens: number): number {
  return chatCostUsdMicros(prices, {
    inputTokens: Buffer.byteLength(JSON.stringify(request.body), "utf8") + HIDDEN_INPUT_TOKENS,
    cachedInputTokens: 0,
    outputTokens: maxOutputTokens,
  });
}

/** Sends a built request. The whole answer, or an `AiEngineError` that says what it cost. */
export async function sendChat(
  adapter: ChatAdapter,
  access: ChatAccess,
  request: AiRequest,
  transport: AiTransport,
  signal?: AbortSignal,
): Promise<ChatReply> {
  const who = adapter.who(access);
  const read = adapter.read(access, await askJson(who, transport, request, signal));
  const { end, text, usage } = read;
  const costUsdMicros = chatCostUsdMicros(access, usage);
  const invalid = (what: string) =>
    new AiEngineError("RESPONSE_INVALID", `${who}'s answer: ${what}`, costUsdMicros);

  if (end === "declined") throw new AiEngineError("DECLINED", `${who} declined to answer`, costUsdMicros);
  if (end === "cut") throw new AiEngineError("INCOMPLETE", `${who} did not finish the answer`, costUsdMicros);
  // Calls beside a finished answer would stay without results, and the next request would be refused.
  if ((end === "tools") !== read.toolCalls.length > 0) throw invalid("tool calls and the ending disagree");
  if (read.toolCalls.some((call) => !call.id || !call.name)) throw invalid("a tool call without a name");
  if (end === "answer" && !text.trim()) throw invalid("no text");

  const toolCalls = read.toolCalls;
  return {
    text,
    toolCalls,
    turn: { role: "assistant", text, toolCalls, own: { by: modelKey(access), items: read.items } },
    model: read.model || access.model,
    usage,
    costUsdMicros,
  };
}
