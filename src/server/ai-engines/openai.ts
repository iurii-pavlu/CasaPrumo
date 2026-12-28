/**
 * ChatGPT through OpenAI's Responses API with the web search tool (C-25). `chat-latest` is the model
 * ChatGPT itself uses. Checked against OpenAI's documentation on 28/12/2026; what could not be
 * verified without a key is listed in docs/BACKEND.md §22.2b.
 */
import { costUsdMicros } from "./cost";
import { AiEngineError } from "./errors";
import {
  askJson,
  citedPages,
  countOf,
  COUNTRY,
  headerKey,
  objects,
  isObject,
  REGION,
  textOf,
  TIME_ZONE,
  unreadable,
} from "./json";
import type { AiTransport } from "./transport";
import type { AiAccess, AiAssistant, AiQuestion, AiReply } from "./types";

export const OPENAI_URL = "https://api.openai.com/v1/responses";
/** Thinking included. */
const MAX_OUTPUT_TOKENS = 4096;
const MAX_SEARCHES = 2;
/** UNVERIFIED: what two searches with a small context read, as an upper guess. */
const MAX_INPUT_TOKENS = 60_000;
const WHO = "OpenAI";

export class OpenAiAssistant implements AiAssistant {
  readonly engine = "chatgpt";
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
        url: OPENAI_URL,
        headers: { Authorization: `Bearer ${headerKey(WHO, this.#access.apiKey)}` },
        body: {
          model: this.model,
          input: text,
          tools: [
            {
              type: "web_search",
              search_context_size: "low",
              user_location: {
                type: "approximate",
                country: COUNTRY,
                region: REGION,
                ...(city !== null && { city }),
                timezone: TIME_ZONE,
              },
            },
          ],
          max_tool_calls: MAX_SEARCHES,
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
    // Every call of the tool, also one that opens a page: rather one cent too many than too few.
    const searches = output.filter((item) => item.type === "web_search_call").length;
    const cost = costUsdMicros(this.#access, { inputTokens, outputTokens, searches });

    const parts = output.filter((item) => item.type === "message").flatMap((item) => objects(item.content));
    if (parts.some((part) => part.type === "refusal"))
      throw new AiEngineError("DECLINED", `${WHO} declined to answer`, cost);
    if (body.status !== "completed")
      throw new AiEngineError("INCOMPLETE", `${WHO} did not finish the answer`, cost);
    const answer = parts.filter((part) => part.type === "output_text");
    const text = answer.map((part) => textOf(part.text)).join("\n");
    if (!text.trim()) throw new AiEngineError("RESPONSE_INVALID", `${WHO}'s answer: no text`, cost);
    const citations = answer
      .flatMap((part) => objects(part.annotations))
      .filter((a) => a.type === "url_citation");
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
