/**
 * Answers of the three API types in the shapes of their documentation (28/12/2026), for the tests
 * (H-02). Never a real answer: every figure and name is invented.
 */
type Patch = Record<string, unknown>;

export const ANSWER = "Оплачено 7 заказов на R$ 3.150,00.";
export const CALL = {
  id: "call_example",
  name: "query_metrics",
  input: { metric: "orders_paid", period: { from: "2026-12-01", to: "2026-12-28" } },
};

/** Kimi and DeepSeek. */
export const chatAnswer = (patch: Patch = {}, message: Patch = {}) => ({
  id: "chatcmpl_example",
  object: "chat.completion",
  model: "kimi-k3.1-pro",
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: { role: "assistant", content: ANSWER, reasoning_content: "thought", ...message },
    },
  ],
  usage: {
    prompt_tokens: 1000,
    completion_tokens: 200,
    total_tokens: 1200,
    prompt_tokens_details: { cached_tokens: 400 },
  },
  ...patch,
});

export const chatToolCall = (args = JSON.stringify(CALL.input)) => {
  const message = {
    role: "assistant",
    content: "",
    reasoning_content: "thought",
    tool_calls: [{ id: CALL.id, type: "function", function: { name: CALL.name, arguments: args } }],
  };
  return chatAnswer({ choices: [{ index: 0, finish_reason: "tool_calls", message }] });
};

const reasoning = { type: "reasoning", id: "rs_example", summary: [], encrypted_content: "sealed" };

export const responsesAnswer = (patch: Patch = {}) => ({
  id: "resp_example",
  object: "response",
  status: "completed",
  model: "gpt-example",
  output: [
    reasoning,
    {
      type: "message",
      id: "msg_example",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: ANSWER, annotations: [] }],
    },
  ],
  usage: {
    input_tokens: 1000,
    input_tokens_details: { cached_tokens: 400 },
    output_tokens: 200,
    total_tokens: 1200,
  },
  ...patch,
});

export const responsesToolCall = (args = JSON.stringify(CALL.input)) =>
  responsesAnswer({
    output: [
      reasoning,
      {
        type: "function_call",
        id: "fc_example",
        call_id: CALL.id,
        name: CALL.name,
        arguments: args,
        status: "completed",
      },
    ],
  });

const thinking = { type: "thinking", thinking: "", signature: "sealed" };

export const messagesAnswer = (patch: Patch = {}) => ({
  id: "msg_example",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-6",
  content: [thinking, { type: "text", text: ANSWER }],
  stop_reason: "end_turn",
  usage: {
    input_tokens: 600,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 400,
    output_tokens: 200,
  },
  ...patch,
});

export const messagesToolCall = (input: unknown = CALL.input) =>
  messagesAnswer({
    content: [thinking, { type: "tool_use", id: CALL.id, name: CALL.name, input }],
    stop_reason: "tool_use",
  });
