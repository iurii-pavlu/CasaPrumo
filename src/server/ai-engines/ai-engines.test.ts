import { describe, expect, it } from "vitest";
import { ClaudeAssistant } from "./claude";
import { costUsdMicros, usdToMicros } from "./cost";
import { AiEngineError } from "./errors";
import { ANSWER, claudeAnswer, openAiAnswer, perplexityAnswer, recorded } from "./fixtures";
import { OpenAiAssistant } from "./openai";
import { PerplexityAssistant } from "./perplexity";
import { httpsPost, type AiTransport } from "./transport";
import type { AiAccess, AiAssistant } from "./types";

// C-25: the adapters on answers in the providers' documented shapes; nothing here calls a provider.

const KEY = "example-key-not-real";
const access = (patch: Partial<AiAccess> = {}): AiAccess => ({
  model: "example-model",
  apiKey: KEY,
  inputCentsPerMtok: 200,
  outputCentsPerMtok: 1000,
  searchCentsPerK: 1000,
  ...patch,
});
const question = { text: "Quem instala cortineiro em Blumenau?", city: "Blumenau" };

const makers = {
  chatgpt: (t: AiTransport, a = access()) => new OpenAiAssistant(a, t),
  perplexity: (t: AiTransport, a = access()) => new PerplexityAssistant(a, t),
  claude: (t: AiTransport, a = access()) => new ClaudeAssistant(a, t),
} satisfies Record<string, (t: AiTransport, a?: AiAccess) => AiAssistant>;
const engines = Object.keys(makers) as (keyof typeof makers)[];
const good = { chatgpt: openAiAnswer, perplexity: perplexityAnswer, claude: claudeAnswer };

const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    if (error instanceof AiEngineError)
      return { code: error.code, cost: error.costUsdMicros, fatal: error.fatal, message: error.message };
    throw error;
  }
  return null;
};

describe("the price of a call (C-25)", () => {
  it("counts tokens and searches in millionths of a dollar, rounded up", () => {
    const prices = access();
    expect(costUsdMicros(prices, { inputTokens: 1_000_000, outputTokens: 0, searches: 0 })).toBe(2_000_000);
    expect(costUsdMicros(prices, { inputTokens: 0, outputTokens: 1_000_000, searches: 2 })).toBe(10_020_000);
    expect(
      costUsdMicros(access({ inputCentsPerMtok: 25 }), { inputTokens: 1, outputTokens: 0, searches: 0 }),
    ).toBe(1);
  });

  it("takes a provider's own figure only when it is a price", () => {
    expect(usdToMicros(0.02665)).toBe(26_650);
    expect(usdToMicros(0)).toBe(0);
    for (const odd of [-1, Number.NaN, "0.02", null, undefined, 5000]) expect(usdToMicros(odd)).toBeNull();
  });
});

describe("asking the assistants (C-25)", () => {
  it("sends the question and its city, nothing else about us, and the key only in a header", async () => {
    for (const engine of engines) {
      const transport = recorded(() => good[engine]());
      await makers[engine](transport).ask(question);
      const [{ url, headers, body }] = transport.asked;
      expect(new URL(url).protocol, engine).toBe("https:");
      expect(url.includes(KEY), engine).toBe(false);
      expect(
        Object.values(headers).filter((v) => v.includes(KEY)),
        engine,
      ).toHaveLength(1);
      const sent = JSON.stringify(body);
      expect(sent.includes(KEY), engine).toBe(false);
      expect(sent, engine).toContain(question.text);
      expect(sent, engine).toContain('"city":"Blumenau"');
      expect(sent, engine).toContain('"country":"BR"');
      expect(/casa.?prumo/i.test(sent), engine).toBe(false);
    }
  });

  it("asks for the region alone when the question is about both cities", async () => {
    for (const engine of engines) {
      const transport = recorded(() => good[engine]());
      await makers[engine](transport).ask({ ...question, city: null });
      const sent = JSON.stringify(transport.asked[0].body);
      expect(sent.includes('"city"'), engine).toBe(false);
      expect(sent, engine).toContain("Santa Catarina");
    }
  });

  it("limits searches and the answer's length in every request", async () => {
    const bodyOf = async (engine: keyof typeof makers) => {
      const transport = recorded(() => good[engine]());
      await makers[engine](transport).ask(question);
      return transport.asked[0].body;
    };
    expect(await bodyOf("chatgpt")).toMatchObject({
      max_tool_calls: 2,
      max_output_tokens: 4096,
      store: false,
    });
    expect(await bodyOf("perplexity")).toMatchObject({ max_steps: 3, max_output_tokens: 2048, store: false });
    expect(await bodyOf("claude")).toMatchObject({ max_tokens: 4096 });
    expect(JSON.stringify(await bodyOf("claude"))).toContain('"max_uses":2');
  });

  it("reads the answer, what it cites, the usage and the price", async () => {
    const cited = [{ url: "https://guia.example/cortinas", title: "Guia Exemplo" }];
    const chatgpt = await makers.chatgpt(recorded(() => openAiAnswer())).ask(question);
    expect(chatgpt).toEqual({
      text: ANSWER,
      cited: [{ url: "https://guia.example/cortinas?cidade=blumenau", title: "Guia Exemplo" }],
      model: "chat-latest",
      inputTokens: 9000,
      outputTokens: 600,
      searches: 1,
      costUsdMicros: 18_000 + 6_000 + 10_000,
    });
    const perplexity = await makers
      .perplexity(
        recorded(() => perplexityAnswer()),
        access({ inputCentsPerMtok: 25, outputCentsPerMtok: 250, searchCentsPerK: 250 }),
      )
      .ask(question);
    expect(perplexity).toMatchObject({ cited, searches: 1, costUsdMicros: 4_750 });
    expect(perplexity.text.includes("[2]")).toBe(false);
    const claude = await makers.claude(recorded(() => claudeAnswer())).ask(question);
    // Not the words before the search, which repeat nothing it found.
    expect(claude).toMatchObject({
      text: ANSWER,
      cited,
      searches: 1,
      costUsdMicros: 16_000 + 7_000 + 10_000,
    });
  });

  it("counts Perplexity's own figure when it is the higher one", async () => {
    const dear = perplexityAnswer(ANSWER, {
      usage: { input_tokens: 100, output_tokens: 10, cost: { currency: "USD", total_cost: 0.09 } },
    });
    expect((await makers.perplexity(recorded(() => dear)).ask(question)).costUsdMicros).toBe(90_000);
  });

  it("never expects a call to cost less than a usual one does", async () => {
    for (const engine of engines) {
      const assistant = makers[engine](recorded(() => good[engine]()));
      expect(assistant.ceilingUsdMicros, engine).toBeGreaterThan(
        (await assistant.ask(question)).costUsdMicros,
      );
    }
  });

  it("does not count a cut or declined answer as an answer, but does count its price", async () => {
    const cases: [AiAssistant, string][] = [
      [makers.chatgpt(recorded(() => openAiAnswer(ANSWER, { status: "incomplete" }))), "INCOMPLETE"],
      [makers.perplexity(recorded(() => perplexityAnswer(ANSWER, { status: "failed" }))), "INCOMPLETE"],
      [makers.claude(recorded(() => claudeAnswer(ANSWER, { stop_reason: "max_tokens" }))), "INCOMPLETE"],
      [makers.claude(recorded(() => claudeAnswer(ANSWER, { stop_reason: "pause_turn" }))), "INCOMPLETE"],
      [makers.claude(recorded(() => claudeAnswer(ANSWER, { stop_reason: "refusal" }))), "DECLINED"],
      [makers.chatgpt(recorded(() => openAiAnswer(" "))), "RESPONSE_INVALID"],
    ];
    for (const [assistant, code] of cases) {
      const failed = await failure(assistant.ask(question));
      expect(failed?.code, code).toBe(code);
      expect(failed?.cost, code).toBeGreaterThan(0);
      expect(failed?.fatal, code).toBe(false);
    }
  });

  it("says why a provider refused, without its words, and that the call was free", async () => {
    const said = (status: number, code = "x") => ({
      status,
      body: JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}`, code, type: code } }),
    });
    const expected: [number, string, string, boolean][] = [
      [401, "x", "ACCESS_DENIED", true],
      [402, "x", "BILLING", true],
      [403, "x", "ACCESS_DENIED", true],
      [404, "x", "MODEL_UNKNOWN", true],
      [429, "x", "RATE_LIMITED", false],
      [429, "insufficient_quota", "BILLING", true],
      [400, "x", "REQUEST_REFUSED", true],
      [500, "x", "UNAVAILABLE", false],
      [529, "x", "UNAVAILABLE", false],
    ];
    for (const engine of engines)
      for (const [status, word, code, fatal] of expected) {
        const failed = await failure(makers[engine](recorded(() => said(status, word))).ask(question));
        expect(
          { code: failed?.code, cost: failed?.cost, fatal: failed?.fatal },
          `${engine} ${status}`,
        ).toEqual({
          code,
          cost: 0,
          fatal,
        });
        expect(failed?.message.includes(KEY), engine).toBe(false);
      }
  });

  it("does not know the price of an answer it cannot read", async () => {
    for (const engine of engines)
      for (const body of [
        "<html>",
        "[]",
        "{}",
        JSON.stringify({ ...good[engine](), usage: { input_tokens: -1 } }),
      ]) {
        const failed = await failure(makers[engine](recorded(() => ({ status: 200, body }))).ask(question));
        expect({ code: failed?.code, cost: failed?.cost }, `${engine} ${body.slice(0, 10)}`).toEqual({
          code: "RESPONSE_INVALID",
          cost: null,
        });
      }
  });

  it("refuses a key that would break the header, before any call", async () => {
    for (const engine of engines) {
      const transport = recorded(() => good[engine]());
      const failed = await failure(
        makers[engine](transport, access({ apiKey: "two words\n" })).ask(question),
      );
      expect(failed?.code, engine).toBe("ACCESS_DENIED");
      expect(transport.asked, engine).toHaveLength(0);
    }
  });

  it("goes over https only", async () => {
    const failed = await failure(httpsPost({ url: "http://provider.example/", headers: {}, body: {} }));
    expect(failed).toMatchObject({ code: "INTERNAL", cost: 0 });
  });
});
