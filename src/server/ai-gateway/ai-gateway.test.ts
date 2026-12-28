import { describe, expect, it } from "vitest";
import { AiEngineError } from "@/server/ai-engines/errors";
import { recorded } from "@/server/ai-engines/fixtures";
import type { AiRequest } from "@/server/ai-engines/transport";
import { ceilingUsdMicros, chatAdapters, chatCostUsdMicros, sendChat } from "./ask";
import {
  ANSWER,
  CALL,
  chatAnswer,
  chatToolCall,
  messagesAnswer,
  messagesToolCall,
  responsesAnswer,
  responsesToolCall,
} from "./fixtures";
import { mayStandIn, standInReply } from "./stand-in";
import type { ChatAccess, ChatApiType, ChatMessage, ChatRequest } from "./types";

// H-02: the three API types on answers in the providers' documented shapes; nothing here calls one.

const KEY = "example-key-not-real";
const types = ["openai_chat", "openai_responses", "anthropic_messages"] as const;
const access = (type: ChatApiType, patch: Partial<ChatAccess> = {}): ChatAccess => ({
  connectionId: "c-1",
  provider: type === "openai_chat" ? "moonshot" : null,
  model: "example-model",
  apiKey: KEY,
  inputCentsPerMtok: 200,
  cachedInputCentsPerMtok: 20,
  outputCentsPerMtok: 1000,
  ...patch,
});
const chat = (
  messages: ChatMessage[] = [{ role: "user", text: "Сколько заказов оплачено?" }],
): ChatRequest => ({
  system: "Отвечай коротко.",
  messages,
  tools: [
    { name: CALL.name, description: "A metric of a period", parameters: { type: "object", properties: {} } },
  ],
  maxOutputTokens: 4000,
});
const answers = {
  openai_chat: chatAnswer,
  openai_responses: responsesAnswer,
  anthropic_messages: messagesAnswer,
};
const calls = {
  openai_chat: chatToolCall,
  openai_responses: responsesToolCall,
  anthropic_messages: messagesToolCall,
};

const send = (type: ChatApiType, said: unknown, request = chat(), patch: Partial<ChatAccess> = {}) => {
  const adapter = chatAdapters[type];
  const mine = access(type, patch);
  return sendChat(
    adapter,
    mine,
    adapter.build(mine, request),
    recorded(() => said),
  );
};
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    if (error instanceof AiEngineError) return { code: error.code, cost: error.costUsdMicros };
    throw error;
  }
  return null;
};
/** 600 tokens at the full price, 400 cached, 200 out. */
const COST = 1200 + 80 + 2000;

describe("asking a chat model (H-02)", () => {
  it("reads the answer, the tokens and the price of every type", async () => {
    for (const type of types) {
      const reply = await send(type, answers[type]());
      expect(reply.text, type).toBe(ANSWER);
      expect(reply.toolCalls, type).toEqual([]);
      expect(reply.usage, type).toEqual({ inputTokens: 600, cachedInputTokens: 400, outputTokens: 200 });
      expect(reply.costUsdMicros, type).toBe(COST);
    }
  });

  it("sends the key only in a header, to its own provider, and asks for nothing to be kept", () => {
    const urls = {
      openai_chat: "https://api.moonshot.ai/v1/chat/completions",
      openai_responses: "https://api.openai.com/v1/responses",
      anthropic_messages: "https://api.anthropic.com/v1/messages",
    };
    for (const type of types) {
      const { url, headers, body } = chatAdapters[type].build(access(type), chat());
      expect(url, type).toBe(urls[type]);
      expect(
        Object.values(headers).filter((v) => v.includes(KEY)),
        type,
      ).toHaveLength(1);
      expect(JSON.stringify(body).includes(KEY), type).toBe(false);
    }
    const deepseek = chatAdapters.openai_chat.build(access("openai_chat", { provider: "deepseek" }), chat());
    expect(deepseek.url).toBe("https://api.deepseek.com/chat/completions");
    expect(deepseek.body.max_tokens).toBe(4000);
    expect(chatAdapters.openai_chat.build(access("openai_chat"), chat()).body.max_completion_tokens).toBe(
      4000,
    );
    expect(chatAdapters.openai_responses.build(access("openai_responses"), chat()).body.store).toBe(false);
  });

  it("a key with a line break is refused before anything is sent", () => {
    for (const type of types)
      expect(() => chatAdapters[type].build(access(type, { apiKey: "a\nb" }), chat()), type).toThrow(
        AiEngineError,
      );
  });
});

describe("tools (H-02)", () => {
  it("reads a call, and gives the model its own turn back unchanged with the result", async () => {
    for (const type of types) {
      const reply = await send(type, calls[type]());
      expect(reply.toolCalls, type).toEqual([CALL]);
      const next = chat([
        ...chat().messages,
        reply.turn,
        { role: "tools", results: [{ callId: CALL.id, text: '{"value":7}' }] },
      ]);
      const sent = JSON.stringify(chatAdapters[type].build(access(type), next).body);
      // The thinking of each type, as the provider wrote it.
      expect(sent, type).toContain(type === "openai_chat" ? '"reasoning_content":"thought"' : "sealed");
      expect(sent.split(CALL.id).length - 1, type).toBe(2);
      expect(sent, type).toContain('{\\"value\\":7}');
    }
  });

  it("another model gets the text and the calls, not the thinking it cannot read", async () => {
    for (const from of types)
      for (const to of types) {
        const { turn } = await send(from, calls[from]());
        const next = chat([
          ...chat().messages,
          turn,
          { role: "tools", results: [{ callId: CALL.id, text: "no such month", failed: true }] },
        ]);
        const other = access(to, { connectionId: "c-2" });
        const sent = JSON.stringify(chatAdapters[to].build(other, next).body);
        expect(sent.includes("sealed") || sent.includes('"thought"'), `${from} → ${to}`).toBe(false);
        expect(sent, `${from} → ${to}`).toContain(CALL.name);
        expect(sent, `${from} → ${to}`).toContain(
          to === "anthropic_messages" ? '"is_error":true' : "ERROR: no such month",
        );
      }
  });

  it("an input that is not a JSON object is handed over as null, never guessed", async () => {
    for (const bad of ["{", "[1]", '"x"', "null"]) {
      expect((await send("openai_chat", chatToolCall(bad))).toolCalls[0]!.input).toBeNull();
      expect((await send("openai_responses", responsesToolCall(bad))).toolCalls[0]!.input).toBeNull();
    }
    expect((await send("anthropic_messages", messagesToolCall("x"))).toolCalls[0]!.input).toBeNull();
  });
});

describe("what is not an answer (H-02)", () => {
  const cut = {
    openai_chat: { choices: [{ finish_reason: "length", message: { content: "Опла" } }] },
    openai_responses: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
    anthropic_messages: { stop_reason: "max_tokens" },
  };
  const declined = {
    openai_chat: { choices: [{ finish_reason: "content_filter", message: { content: "" } }] },
    openai_responses: {
      output: [{ type: "message", content: [{ type: "refusal", refusal: "I cannot" }] }],
    },
    anthropic_messages: { stop_reason: "refusal", content: [] },
  };
  const empty = {
    openai_chat: { choices: [{ finish_reason: "stop", message: { content: " " } }] },
    openai_responses: { output: [] },
    anthropic_messages: { content: [] },
  };

  it("a cut, declined or empty answer is an error that says what it cost", async () => {
    for (const type of types) {
      expect(await failure(send(type, answers[type](cut[type]))), type).toEqual({
        code: "INCOMPLETE",
        cost: COST,
      });
      expect(await failure(send(type, answers[type](declined[type]))), type).toEqual({
        code: "DECLINED",
        cost: COST,
      });
      expect(await failure(send(type, answers[type](empty[type]))), type).toEqual({
        code: "RESPONSE_INVALID",
        cost: COST,
      });
    }
  });

  it("a tool call in a cut answer is never handed over", async () => {
    const half = messagesToolCall();
    expect(await failure(send("anthropic_messages", { ...half, stop_reason: "max_tokens" }))).toMatchObject({
      code: "INCOMPLETE",
    });
    expect(await failure(send("anthropic_messages", { ...half, stop_reason: "end_turn" }))).toMatchObject({
      code: "RESPONSE_INVALID",
    });
  });

  it("an answer without token counts has no known price", async () => {
    for (const type of types)
      expect(await failure(send(type, answers[type]({ usage: null }))), type).toEqual({
        code: "RESPONSE_INVALID",
        cost: null,
      });
  });

  it("tells an empty account from a busy provider, and repeats nothing a provider wrote", async () => {
    const said = (type: string) => ({
      status: 429,
      body: JSON.stringify({ error: { type, message: `key ${KEY}` } }),
    });
    expect(await failure(send("openai_chat", said("exceeded_current_quota_error")))).toEqual({
      code: "BILLING",
      cost: 0,
    });
    expect(await failure(send("openai_chat", said("engine_overloaded_error")))).toEqual({
      code: "RATE_LIMITED",
      cost: 0,
    });
    const error = await send("openai_chat", said("x")).catch((e: unknown) => e);
    expect(String(error)).toContain("Moonshot answered 429");
    expect(String(error).includes(KEY)).toBe(false);
  });
});

describe("the price of a call (H-02)", () => {
  it("charges cached tokens at their own price, or at the full one when none is known", () => {
    const usage = { inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 1_000_000 };
    expect(chatCostUsdMicros(access("openai_chat"), usage)).toBe(2_000_000 + 200_000 + 10_000_000);
    expect(chatCostUsdMicros(access("openai_chat", { cachedInputCentsPerMtok: null }), usage)).toBe(
      14_000_000,
    );
    expect(
      chatCostUsdMicros(access("openai_chat"), { inputTokens: 0, cachedInputTokens: 1, outputTokens: 0 }),
    ).toBe(1);
  });

  it("the ceiling holds a token for every byte sent and the whole room for the answer", () => {
    const request = (text: string): AiRequest => ({ url: "https://x.example", headers: {}, body: { text } });
    const at = (text: string) => ceilingUsdMicros(access("openai_chat"), request(text), 4000);
    // {"text":""} is 11 bytes; a Cyrillic letter is two.
    expect(at("")).toBe(Math.ceil(((11 + 2000) * 200 + 4000 * 1000) / 100));
    expect(at("я".repeat(500)) - at("")).toBe(2000);
  });
});

describe("the stand-in (H-02)", () => {
  it("answers on this PC only, says what it is and costs nothing", () => {
    expect(mayStandIn({ APP_BASE_URL: "http://localhost:3000" })).toBe(true);
    expect(mayStandIn({ APP_BASE_URL: "https://painel.casaprumo.example" })).toBe(false);
    expect(mayStandIn({})).toBe(false);
    const reply = standInReply(chat());
    expect(reply.text).toContain("[ТЕСТ]");
    expect(reply.text).toContain("Сколько заказов оплачено?");
    expect(reply.costUsdMicros).toBe(0);
  });
});
