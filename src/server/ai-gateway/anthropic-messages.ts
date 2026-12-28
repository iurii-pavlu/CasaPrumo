/**
 * Anthropic's Messages API (H-02), over plain HTTPS as in C-25 (ADR 0016). Checked against Anthropic's
 * documentation on 28/12/2026; docs/BACKEND.md §16.1 lists what needs a key to verify.
 */
import { ANTHROPIC_URL, ANTHROPIC_VERSION } from "@/server/ai-engines/claude";
import {
  countOf,
  headerKey,
  isObject,
  objects,
  textOf,
  unreadable,
  type Json,
} from "@/server/ai-engines/json";
import { ownItems, type ChatAdapter, type ChatReading } from "./types";

const WHO = "Anthropic";
/** The provider's own default, said aloud: thinking cannot be switched off. H-06 compares levels. */
const EFFORT = "medium";

export const anthropicMessages: ChatAdapter = {
  who: () => WHO,

  build(access, chat) {
    const messages = chat.messages.map((message): Json => {
      if (message.role === "user") return { role: "user", content: message.text };
      if (message.role === "tools")
        return {
          role: "user",
          content: message.results.map((r) => ({
            type: "tool_result",
            tool_use_id: r.callId,
            content: r.text,
            ...(r.failed && { is_error: true }),
          })),
        };
      return {
        role: "assistant",
        content: ownItems(access, message) ?? [
          // An empty text block is refused.
          ...(message.text.trim() ? [{ type: "text", text: message.text }] : []),
          ...message.toolCalls.map((call) => ({
            type: "tool_use",
            id: call.id,
            name: call.name,
            input: call.input ?? {},
          })),
        ],
      };
    });
    return {
      url: ANTHROPIC_URL,
      headers: {
        "x-api-key": headerKey(WHO, access.apiKey),
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: {
        model: access.model,
        max_tokens: chat.maxOutputTokens,
        system: chat.system,
        messages,
        ...(chat.tools.length > 0 && {
          tools: chat.tools.map(({ name, description, parameters }) => ({
            name,
            description,
            input_schema: parameters,
          })),
        }),
        output_config: { effort: EFFORT },
      },
    };
  },

  read(_access, body): ChatReading {
    const usage = isObject(body.usage) ? body.usage : {};
    // The three input counts are apart. Nothing asks for a cache, so its writes should be none.
    const fresh = countOf(usage.input_tokens);
    const written = countOf(usage.cache_creation_input_tokens ?? 0);
    const cachedInputTokens = countOf(usage.cache_read_input_tokens ?? 0);
    const outputTokens = countOf(usage.output_tokens);
    if (
      fresh === undefined ||
      written === undefined ||
      cachedInputTokens === undefined ||
      outputTokens === undefined
    )
      throw unreadable(WHO, "no token counts");

    const items = objects(body.content);
    const ends: Record<string, ChatReading["end"]> = {
      end_turn: "answer",
      tool_use: "tools",
      refusal: "declined",
    };
    return {
      // A tool call in a cut answer can look whole and hold half its input: only `tool_use` runs one.
      end: ends[textOf(body.stop_reason)] ?? "cut",
      text: items
        .filter((block) => block.type === "text")
        .map((block) => textOf(block.text))
        .join(""),
      toolCalls: items
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
          id: textOf(block.id),
          name: textOf(block.name),
          input: isObject(block.input) ? block.input : null,
        })),
      items,
      model: textOf(body.model),
      usage: { inputTokens: fresh + written, cachedInputTokens, outputTokens },
    };
  },
};
