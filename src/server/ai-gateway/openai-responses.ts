/**
 * OpenAI's Responses API (H-02). Nothing is stored at OpenAI (`store: false`), so the model's thinking
 * comes back encrypted and goes back with the next request. Checked against OpenAI's documentation on
 * 28/12/2026; docs/BACKEND.md §16.1 lists what needs a key to verify.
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
import { OPENAI_URL } from "@/server/ai-engines/openai";
import { inputOf, ownItems, resultText, type ChatAdapter, type ChatReading } from "./types";

const WHO = "OpenAI";

export const openAiResponses: ChatAdapter = {
  who: () => WHO,

  build(access, chat) {
    const input = chat.messages.flatMap((message): Json[] => {
      if (message.role === "user") return [{ role: "user", content: message.text }];
      if (message.role === "tools")
        return message.results.map((r) => ({
          type: "function_call_output",
          call_id: r.callId,
          output: resultText(r),
        }));
      return (
        ownItems(access, message) ?? [
          ...(message.text ? [{ role: "assistant", content: message.text }] : []),
          ...message.toolCalls.map((call) => ({
            type: "function_call",
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(call.input ?? {}),
          })),
        ]
      );
    });
    return {
      url: OPENAI_URL,
      headers: { Authorization: `Bearer ${headerKey(WHO, access.apiKey)}` },
      body: {
        model: access.model,
        instructions: chat.system,
        input,
        ...(chat.tools.length > 0 && {
          tools: chat.tools.map(({ name, description, parameters }) => ({
            type: "function",
            name,
            description,
            parameters,
            // Strict mode wants every field required; our schemas have optional ones and are checked here.
            strict: false,
          })),
        }),
        max_output_tokens: chat.maxOutputTokens,
        store: false,
        include: ["reasoning.encrypted_content"],
      },
    };
  },

  read(_access, body): ChatReading {
    const usage = isObject(body.usage) ? body.usage : {};
    const details = isObject(usage.input_tokens_details) ? usage.input_tokens_details : {};
    const input = countOf(usage.input_tokens);
    const outputTokens = countOf(usage.output_tokens);
    if (input === undefined || outputTokens === undefined) throw unreadable(WHO, "no token counts");
    const cached = countOf(details.cached_tokens) ?? 0;
    const cachedInputTokens = cached <= input ? cached : 0;

    const items = objects(body.output);
    const parts = items.filter((item) => item.type === "message").flatMap((item) => objects(item.content));
    const calls = items.filter((item) => item.type === "function_call");
    const end = parts.some((part) => part.type === "refusal")
      ? "declined"
      : body.status !== "completed"
        ? "cut"
        : calls.length > 0
          ? "tools"
          : "answer";
    return {
      end,
      text: parts
        .filter((part) => part.type === "output_text")
        .map((part) => textOf(part.text))
        .join("\n"),
      toolCalls: calls.map((call) => ({
        id: textOf(call.call_id),
        name: textOf(call.name),
        input: inputOf(call.arguments),
      })),
      items,
      model: textOf(body.model),
      usage: { inputTokens: input - cachedInputTokens, cachedInputTokens, outputTokens },
    };
  },
};
