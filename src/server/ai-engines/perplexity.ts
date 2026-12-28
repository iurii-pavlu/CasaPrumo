/**
 * Perplexity through its Agent API (C-25) with its own search model. BACKEND §22.1 named the Sonar
 * API, which Perplexity ended on 27/09/2026. Checked against Perplexity's documentation on
 * 28/12/2026; what could not be verified without a key is listed in docs/BACKEND.md §22.2b.
 */
import { costUsdMicros, usdToMicros } from "./cost";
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
  unreadable,
} from "./json";
import type { AiTransport } from "./transport";
import type { AiAccess, AiAssistant, AiQuestion, AiReply } from "./types";

export const PERPLEXITY_URL = "https://api.perplexity.ai/v1/agent";
const MAX_OUTPUT_TOKENS = 2048;
/** One step to search, one more search if it wants, one to answer. */
const MAX_STEPS = 3;
/** The tool's own limit on what one search may read. */
const MAX_SEARCH_TOKENS = 8000;
const WHO = "Perplexity";

/** «[1]», «[1][3]», «[web:2]»: numbers of the search results the sentence rests on. */
const MARK = /\[(?:web:)?(\d{1,3})\]/g;

export class PerplexityAssistant implements AiAssistant {
  readonly engine = "perplexity";
  readonly model: string;
  readonly ceilingUsdMicros: number;
  readonly #access: AiAccess;
  readonly #transport: AiTransport;

  constructor(access: AiAccess, transport: AiTransport) {
    this.model = access.model;
    this.#access = access;
    this.#transport = transport;
    this.ceilingUsdMicros = costUsdMicros(access, {
      // Each step reads again what the searches before it found.
      inputTokens: MAX_SEARCH_TOKENS * MAX_STEPS * 2,
      outputTokens: MAX_OUTPUT_TOKENS * MAX_STEPS,
      searches: MAX_STEPS,
    });
  }

  async ask({ text, city }: AiQuestion, signal?: AbortSignal): Promise<AiReply> {
    const body = await askJson(
      WHO,
      this.#transport,
      {
        url: PERPLEXITY_URL,
        headers: { Authorization: `Bearer ${headerKey(WHO, this.#access.apiKey)}` },
        body: {
          model: this.model,
          input: text,
          tools: [
            {
              type: "web_search",
              max_tokens: MAX_SEARCH_TOKENS,
              user_location: { country: COUNTRY, region: REGION, ...(city !== null && { city }) },
            },
          ],
          max_steps: MAX_STEPS,
          max_output_tokens: MAX_OUTPUT_TOKENS,
          store: false,
        },
      },
      signal,
    );
    return this.#read(body);
  }

  #read(body: Record<string, unknown>): AiReply {
    const output = objects(body.output);
    const usage = isObject(body.usage) ? body.usage : {};
    const inputTokens = countOf(usage.input_tokens);
    const outputTokens = countOf(usage.output_tokens);
    if (inputTokens === undefined || outputTokens === undefined) throw unreadable(WHO, "no token counts");
    const found = output.filter((item) => item.type === "search_results");
    const details = isObject(usage.tool_calls_details) ? usage.tool_calls_details : {};
    const counted = isObject(details.search_web) ? countOf(details.search_web.invocation) : undefined;
    const searches = counted ?? found.length;
    // Perplexity says what the call cost; the higher of its figure and ours counts.
    const own = costUsdMicros(this.#access, { inputTokens, outputTokens, searches });
    const told =
      isObject(usage.cost) && usage.cost.currency === "USD" ? usdToMicros(usage.cost.total_cost) : null;
    const cost = Math.max(own, told ?? 0);

    if (body.status !== "completed")
      throw new AiEngineError("INCOMPLETE", `${WHO} did not finish the answer`, cost);
    const parts = output.filter((item) => item.type === "message").flatMap((item) => objects(item.content));
    const raw = parts
      .filter((part) => part.type === "output_text")
      .map((part) => textOf(part.text))
      .join("\n");
    if (!raw.trim()) throw new AiEngineError("RESPONSE_INVALID", `${WHO}'s answer: no text`, cost);
    const results = new Map(found.flatMap((item) => objects(item.results)).map((r) => [r.id, r]));
    const marked = [...raw.matchAll(MARK)].map((m) => results.get(Number(m[1])));
    const annotated = parts
      .flatMap((part) => objects(part.annotations))
      .filter((a) => a.type === "url_citation");
    return {
      text: raw.replace(MARK, ""),
      cited: citedPages(
        [...marked.filter((r) => r !== undefined), ...annotated].map(({ url, title }) => ({ url, title })),
      ),
      model: textOf(body.model) || this.model,
      inputTokens,
      outputTokens,
      searches,
      costUsdMicros: cost,
    };
  }
}
