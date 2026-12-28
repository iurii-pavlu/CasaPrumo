/**
 * Claude through Anthropic's Messages API with the web search tool (C-25). Plain HTTPS as the other
 * two, not Anthropic's SDK: one request shape does not earn a dependency. Checked against
 * Anthropic's documentation on 28/12/2026; what could not be verified without a key is listed in
 * docs/BACKEND.md §22.2b.
 */
import { costUsdMicros } from "./cost";
import { AiEngineError } from "./errors";
import {
  askJson,
  citedPages,
  countOf,
  COUNTRY,
  headerKey,
  isObject,
  objects,
  REGION,
  textOf,
  TIME_ZONE,
  unreadable,
} from "./json";
import type { AiTransport } from "./transport";
import type { AiAccess, AiAssistant, AiQuestion, AiReply } from "./types";

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2026-10-21";
/** Thinking included: this model cannot answer without it, so its effort is kept low. */
const MAX_OUTPUT_TOKENS = 4096;
const MAX_SEARCHES = 2;
/** UNVERIFIED: Anthropic gives no size of a search result; what two searches read, as an upper guess. */
const MAX_INPUT_TOKENS = 60_000;
const WHO = "Anthropic";

export class ClaudeAssistant implements AiAssistant {
  readonly engine = "claude";
  readonly model: string;
  readonly ceilingUsdMicros: number;
  readonly #access: AiAccess;
  readonly #transport: AiTransport;

  constructor(access: AiAccess, transport: AiTransport) {
    this.model = access.model;
    this.#access = access;
    this.#transport = transport;
    this.ceilingUsdMicros = costUsdMicros(access, {
      inputTokens: MAX_INPUT_TOKENS,
      outputTokens: MAX_OUTPUT_TOKENS,
      searches: MAX_SEARCHES,
    });
  }

  async ask({ text, city }: AiQuestion, signal?: AbortSignal): Promise<AiReply> {
    const body = await askJson(
      WHO,
      this.#transport,
      {
        url: ANTHROPIC_URL,
        headers: {
          "x-api-key": headerKey(WHO, this.#access.apiKey),
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: {
          model: this.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          output_config: { effort: "low" },
          messages: [{ role: "user", content: text }],
          tools: [
            {
              type: "web_search_20260318",
              name: "web_search",
              max_uses: MAX_SEARCHES,
              // Searched directly, not from code Claude writes: `max_uses` then bounds the price.
              allowed_callers: ["direct"],
              user_location: {
                type: "approximate",
                country: COUNTRY,
                region: REGION,
                ...(city !== null && { city }),
                timezone: TIME_ZONE,
              },
            },
          ],
        },
      },
      signal,
    );
    return this.#read(body);
  }

  #read(body: Record<string, unknown>): AiReply {
    const usage = isObject(body.usage) ? body.usage : {};
    const parts = [
      usage.input_tokens,
      usage.cache_creation_input_tokens ?? 0,
      usage.cache_read_input_tokens ?? 0,
    ].map(countOf);
    const outputTokens = countOf(usage.output_tokens);
    if (parts.includes(undefined) || outputTokens === undefined) throw unreadable(WHO, "no token counts");
    const inputTokens = parts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
    const tools = isObject(usage.server_tool_use) ? usage.server_tool_use : {};
    const searches = countOf(tools.web_search_requests) ?? 0;
    const cost = costUsdMicros(this.#access, { inputTokens, outputTokens, searches });

    if (body.stop_reason === "refusal")
      throw new AiEngineError("DECLINED", `${WHO} declined to answer`, cost);
    if (body.stop_reason !== "end_turn")
      throw new AiEngineError("INCOMPLETE", `${WHO} did not finish the answer`, cost);
    const content = objects(body.content);
    // What comes before the last search is «let me look», not the answer.
    const searched = content.findLastIndex((block) => block.type === "web_search_tool_result");
    const answer = content.slice(searched + 1).filter((block) => block.type === "text");
    // The answer comes in pieces, cut where a citation begins.
    const text = answer.map((block) => textOf(block.text)).join("");
    if (!text.trim()) throw new AiEngineError("RESPONSE_INVALID", `${WHO}'s answer: no text`, cost);
    const citations = answer
      .flatMap((block) => objects(block.citations))
      .filter((c) => c.type === "web_search_result_location");
    return {
      text,
      cited: citedPages(citations.map(({ url, title }) => ({ url, title }))),
      model: textOf(body.model) || this.model,
      inputTokens,
      outputTokens,
      searches,
      costUsdMicros: cost,
    };
  }
}
