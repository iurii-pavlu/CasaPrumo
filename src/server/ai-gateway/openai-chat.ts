/**
 * OpenAI-compatible Chat Completions: Kimi (Moonshot) and DeepSeek (H-02). The address comes from
 * this list, never from a field, so a key can only go to its own provider. Checked against both
 * providers' documentation on 28/12/2026; docs/BACKEND.md §16.1 lists what needs a key to verify.
 */
import {
  countOf,
  headerKey,
  isObject,
  objects,
  textOf,
  unreadable,
  type Json,
} from "@/server/ai-engines/json";
import { AiEngineError } from "@/server/ai-engines/errors";
import {
  inputOf,
  ownItems,
  resultText,
  type ChatAccess,
  type ChatAdapter,
  type ChatProvider,
  type ChatReading,
} from "./types";

interface Provider {
  who: string;
  url: string;
  /** Moonshot has retired `max_tokens`; DeepSeek knows only that. */
  limitField: "max_completion_tokens" | "max_tokens";
}

export const chatProviders: Record<ChatProvider, Provider> = {
  moonshot: {
    who: "Moonshot",
    url: "https://api.moonshot.ai/v1/chat/completions",
    limitField: "max_completion_tokens",
  },
  deepseek: {
    who: "DeepSeek",
    url: "https://api.deepseek.com/chat/completions",
    limitField: "max_tokens",
  },
};

/** Both accept low, high and max; Kimi's own default is max, the dearest. H-06 compares them. */
const EFFORT = "high";

function providerOf(access: ChatAccess): Provider {
  if (access.provider === null) throw new AiEngineError("INTERNAL", "The connection names no provider", 0);
  return chatProviders[access.provider];
}

export const openAiChat: ChatAdapter = {
  who: (access) => providerOf(access).who,

  build(access, chat) {
    const { who, url, limitField } = providerOf(access);
    const messages = chat.messages.flatMap((message): Json[] => {
      if (message.role === "user") return [{ role: "user", content: message.text }];
      if (message.role === "tools")
        return message.results.map((r) => ({
          role: "tool",
          tool_call_id: r.callId,
          content: resultText(r),
        }));
      return (
        ownItems(access, message) ?? [
          {
            role: "assistant",
            content: message.text,
            // UNVERIFIED: DeepSeek refuses a turn without its thinking when tools are given; a turn
            // that another model wrote has none to give back.
            reasoning_content: "",
            ...(message.toolCalls.length > 0 && {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
              })),
            }),
          },
        ]
      );
    });
    return {
      url,
      headers: { Authorization: `Bearer ${headerKey(who, access.apiKey)}` },
      body: {
        model: access.model,
        messages: [{ role: "system", content: chat.system }, ...messages],
        ...(chat.tools.length > 0 && {
          tools: chat.tools.map(({ name, description, parameters }) => ({
            type: "function",
            function: { name, description, parameters },
          })),
        }),
        reasoning_effort: EFFORT,
        [limitField]: chat.maxOutputTokens,
      },
    };
  },

  read(access, body): ChatReading {
    const { who } = providerOf(access);
    const usage = isObject(body.usage) ? body.usage : {};
    const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
    const input = countOf(usage.prompt_tokens);
    const outputTokens = countOf(usage.completion_tokens);
    if (input === undefined || outputTokens === undefined) throw unreadable(who, "no token counts");
    // More cached tokens than tokens is no count: then all of them at the full price.
    const cached = countOf(details.cached_tokens) ?? 0;
    const cachedInputTokens = cached <= input ? cached : 0;

    const choice = objects(body.choices)[0] ?? {};
    const message = isObject(choice.message) ? choice.message : {};
    const ends: Record<string, ChatReading["end"]> = {
      stop: "answer",
      tool_calls: "tools",
      content_filter: "declined",
    };
    return {
      end: ends[textOf(choice.finish_reason)] ?? "cut",
      text: textOf(message.content),
      toolCalls: objects(message.tool_calls).map((call) => {
        const made = isObject(call.function) ? call.function : {};
        return { id: textOf(call.id), name: textOf(made.name), input: inputOf(made.arguments) };
      }),
      items: [message],
      model: textOf(body.model),
      usage: { inputTokens: input - cachedInputTokens, cachedInputTokens, outputTokens },
    };
  },
};
