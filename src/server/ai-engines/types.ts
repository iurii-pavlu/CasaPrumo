/**
 * An AI assistant with web search, asked one question (C-25, docs/BACKEND.md §22.1). Each provider
 * is an adapter behind this interface; the weekly check knows nothing of their APIs.
 */
import type { AiEngine } from "@/lib/ai-visibility";

/** The assistants a program may ask. Gemini is asked on the phone only (ADR 0016). */
export type AutomaticEngine = Exclude<AiEngine, "gemini">;

/** Nothing but the owner's own question and its city ever leaves the panel. */
export interface AiQuestion {
  text: string;
  /** The city the question is about; null for the region as a whole. */
  city: string | null;
}

export interface AiReply {
  text: string;
  /** Pages the answer cites, in order, each once. */
  cited: { url: string; title: string }[];
  /** The model that answered, as the provider names it. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  costUsdMicros: number;
}

export interface AiAssistant {
  readonly engine: AutomaticEngine;
  readonly model: string;
  /** The most one question is expected to cost; the budget must hold this much before it is asked. */
  readonly ceilingUsdMicros: number;
  /** The whole answer, or an `AiEngineError`. */
  ask(question: AiQuestion, signal?: AbortSignal): Promise<AiReply>;
}

export interface AiPrices {
  inputCentsPerMtok: number;
  outputCentsPerMtok: number;
  searchCentsPerK: number;
}

/** What a connection gives its adapter. */
export interface AiAccess extends AiPrices {
  model: string;
  apiKey: string;
}
