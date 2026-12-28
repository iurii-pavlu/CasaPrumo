/**
 * Which assistants the weekly check may ask (C-25, docs/BACKEND.md §16.1): the rows of
 * `ai_connections` that are switched on and hold a key. No row, no key or switched off: the
 * assistant is off, and there is no stand-in, because an invented answer would be a wrong figure.
 */
import { asc, isNotNull } from "drizzle-orm";
import { aiConnections } from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";
import { decryptSecret, readMasterKey } from "@/server/secrets";
import { ClaudeAssistant } from "./claude";
import { AiEngineError } from "./errors";
import { OpenAiAssistant } from "./openai";
import { PerplexityAssistant } from "./perplexity";
import { httpsPost, type AiTransport } from "./transport";
import type { AiAccess, AiAssistant, AiPrices, AutomaticEngine } from "./types";

/** Associated data of an encrypted key (src/server/secrets). */
export const API_KEY_PURPOSE = "ai_connections.api_key";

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

const adapters: Record<AutomaticEngine, new (access: AiAccess, transport: AiTransport) => AiAssistant> = {
  chatgpt: OpenAiAssistant,
  perplexity: PerplexityAssistant,
  claude: ClaudeAssistant,
};

/** An assistant that is on but cannot be asked: its key does not decrypt. It says so when asked. */
class UnreadableKey implements AiAssistant {
  readonly engine: AutomaticEngine;
  readonly model: string;
  readonly ceilingUsdMicros = 0;
  constructor(engine: AutomaticEngine, model: string) {
    this.engine = engine;
    this.model = model;
  }
  ask(): Promise<never> {
    return Promise.reject(new AiEngineError("KEY_UNREADABLE", "The saved key cannot be decrypted", 0));
  }
}

/** The assistants that are on, in the card's order. Reads under the server's or the owner's scope. */
export async function connectedAssistants(
  db: DbExecutor,
  transport: AiTransport = httpsPost,
  env: Record<string, string | undefined> = process.env,
): Promise<AiAssistant[]> {
  const rows = await db
    .select()
    .from(aiConnections)
    .where(isNotNull(aiConnections.engine))
    .orderBy(asc(aiConnections.engine));
  return rows.flatMap((row) => {
    if (!row.enabled || row.keyEnc === null || row.engine === null || row.engine === "gemini") return [];
    const { engine, model } = row;
    let apiKey: string;
    try {
      apiKey = decryptSecret(row.keyEnc, API_KEY_PURPOSE, readMasterKey(env));
    } catch {
      return [new UnreadableKey(engine, model)];
    }
    return [new adapters[engine]({ ...row, apiKey }, transport)];
  });
}
