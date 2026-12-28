/** What a new connection of the weekly check starts with (C-25, ADR 0016). */
import type { AiPrices, AutomaticEngine } from "./types";

export type AiConnectionType = "openai_responses" | "perplexity_agent" | "anthropic_messages";

export interface EnginePreset extends AiPrices {
  engine: AutomaticEngine;
  name: string;
  type: AiConnectionType;
  model: string;
}

/**
 * What a new connection starts with, in the card's order: models and list prices read in the
 * providers' documentation on 28/12/2026 (US cents). Claude Sonnet, not Opus: with Opus the 42
 * questions of a week would not fit the owner's US$ 3.
 */
export const enginePresets: readonly EnginePreset[] = [
  {
    engine: "chatgpt",
    name: "ChatGPT",
    type: "openai_responses",
    model: "chat-latest",
    inputCentsPerMtok: 500,
    outputCentsPerMtok: 3000,
    searchCentsPerK: 1000,
  },
  {
    engine: "perplexity",
    name: "Perplexity",
    type: "perplexity_agent",
    model: "perplexity/sonar",
    inputCentsPerMtok: 25,
    outputCentsPerMtok: 250,
    searchCentsPerK: 250,
  },
  {
    engine: "claude",
    name: "Claude",
    type: "anthropic_messages",
    model: "claude-sonnet-5-6",
    inputCentsPerMtok: 200,
    outputCentsPerMtok: 1000,
    searchCentsPerK: 1000,
  },
];
