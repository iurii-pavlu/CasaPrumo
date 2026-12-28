/**
 * What answers while no model is connected (H-02): on a PC and in CI only, so the chat can be built and
 * tested without a key. On the server a missing model is said aloud; an invented answer there would be
 * taken for a real figure.
 */
import { isLocalAppUrl } from "@/lib/env";
import type { ChatReply, ChatRequest } from "./types";

export const STAND_IN_MODEL = "stand-in";

/** A forgotten address is a server until it says otherwise. */
export const mayStandIn = (env: Record<string, string | undefined>) =>
  Boolean(env.APP_BASE_URL) && isLocalAppUrl(env.APP_BASE_URL);

/** Says what it is, repeats the question, costs nothing. */
export function standInReply({ messages }: ChatRequest): ChatReply {
  const question = messages.findLast((m) => m.role === "user")?.text ?? "";
  const text = `[ТЕСТ] Настоящая модель ИИ не подключена. Вопрос получен: «${question.slice(0, 200)}»`;
  return {
    text,
    toolCalls: [],
    turn: { role: "assistant", text, toolCalls: [] },
    model: STAND_IN_MODEL,
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    costUsdMicros: 0,
  };
}
