/**
 * One chat interface over every AI provider (H-02, docs/BACKEND.md §16.1, ADR 0017): messages, tools
 * and token counts. A provider's own format stays inside its adapter.
 */
import type { Json } from "@/server/ai-engines/json";
import type { AiRequest } from "@/server/ai-engines/transport";

/** Which API a connection speaks. */
export type ChatApiType = "openai_chat" | "openai_responses" | "anthropic_messages";
/** Whose address an `openai_chat` connection uses: several providers speak it. */
export type ChatProvider = "moonshot" | "deepseek";

export interface ChatTool {
  name: string;
  description: string;
  /** JSON Schema of the input, an object. */
  parameters: Json;
}

export interface ToolCall {
  id: string;
  name: string;
  /** What the model wrote, unchecked; null when it is not a JSON object. The caller validates it. */
  input: Json | null;
}

export interface ToolResult {
  callId: string;
  text: string;
  failed?: boolean;
}

/**
 * A model's turn as its provider wrote it, thinking included. Providers want it back unchanged while
 * tools are used; another connection or model cannot read it and gets the text and the calls.
 */
export interface OwnTurn {
  /** `modelKey` of the model that wrote it. */
  by: string;
  items: Json[];
}

export type ChatMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: readonly ToolCall[]; own?: OwnTurn }
  /** The answers to every call of the turn before, together. */
  | { role: "tools"; results: readonly ToolResult[] };

export interface ChatRequest {
  system: string;
  messages: readonly ChatMessage[];
  tools: readonly ChatTool[];
  /** Thinking included: every model behind the gateway thinks before it answers. */
  maxOutputTokens: number;
}

export interface ChatUsage {
  /** Read at the full price. */
  inputTokens: number;
  /** Read from the provider's cache, at its lower price. */
  cachedInputTokens: number;
  outputTokens: number;
}

/** US cents per 1 million tokens. */
export interface ChatPrices {
  inputCentsPerMtok: number;
  /** Null: as the full price. */
  cachedInputCentsPerMtok: number | null;
  outputCentsPerMtok: number;
}

export interface ChatAccess extends ChatPrices {
  connectionId: string;
  provider: ChatProvider | null;
  model: string;
  apiKey: string;
}

export interface ChatReply {
  text: string;
  /** Not empty: run them and ask again with the results. */
  toolCalls: ToolCall[];
  /** The turn to put into `messages` when the conversation goes on. */
  turn: Extract<ChatMessage, { role: "assistant" }>;
  /** The model that answered, as the provider names it. */
  model: string;
  usage: ChatUsage;
  costUsdMicros: number;
}

/** What an adapter reads out of a provider's 200. */
export interface ChatReading {
  end: "answer" | "tools" | "cut" | "declined";
  text: string;
  toolCalls: ToolCall[];
  items: Json[];
  model: string;
  usage: ChatUsage;
}

export interface ChatAdapter {
  /** The provider's name for our own error texts. */
  who(access: ChatAccess): string;
  build(access: ChatAccess, chat: ChatRequest): AiRequest;
  /** Throws `unreadable` when there are no token counts: such an answer has no known price. */
  read(access: ChatAccess, body: Json): ChatReading;
}

export const modelKey = (access: Pick<ChatAccess, "connectionId" | "model">) =>
  `${access.connectionId}:${access.model}`;

/** The provider's own items of a turn, when this very model wrote it. */
export const ownItems = (access: ChatAccess, turn: { own?: OwnTurn }): Json[] | null =>
  turn.own?.by === modelKey(access) ? turn.own.items : null;

/** The input of a call from the JSON text two of the three APIs give. */
export function inputOf(text: unknown): Json | null {
  if (typeof text !== "string") return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
}

/** A failed tool's text, for the APIs that have no field for it. */
export const resultText = ({ text, failed }: ToolResult) => (failed ? `ERROR: ${text}` : text);
