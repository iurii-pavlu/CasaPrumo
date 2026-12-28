/**
 * Answers of the three providers in the shapes of their documentation (28/12/2026), for the tests
 * (C-25). Never a real answer: every company, address and number is invented.
 */
import type { AiRequest, AiResponse, AiTransport } from "./transport";

export const ANSWER = `Algumas opções em Blumenau:

1. **Cortinas Exemplo A** – boa nota no Google
2. **Casa Prumo** – instala cortineiros e trilhos
3. **Decor Exemplo C** – loja com instalação`;

type Patch = Record<string, unknown>;

export const openAiAnswer = (text = ANSWER, patch: Patch = {}) => ({
  id: "resp_example",
  object: "response",
  status: "completed",
  model: "chat-latest",
  output: [
    {
      type: "web_search_call",
      id: "ws_example",
      status: "completed",
      action: { type: "search", queries: ["instalador de cortineiro Blumenau"] },
    },
    {
      type: "message",
      id: "msg_example",
      status: "completed",
      role: "assistant",
      content: [
        {
          type: "output_text",
          text,
          annotations: [
            {
              type: "url_citation",
              start_index: 32,
              end_index: 50,
              url: "https://guia.example/cortinas?cidade=blumenau&utm_source=openai#notas",
              title: "Guia Exemplo",
            },
            {
              type: "url_citation",
              start_index: 60,
              end_index: 70,
              url: "https://guia.example/cortinas?cidade=blumenau&utm_source=openai",
              title: "Guia Exemplo",
            },
          ],
        },
      ],
    },
  ],
  usage: { input_tokens: 9000, output_tokens: 600, total_tokens: 9600 },
  ...patch,
});

export const perplexityAnswer = (text = ANSWER.replace("Google", "Google [2]"), patch: Patch = {}) => ({
  id: "resp_example",
  object: "response",
  status: "completed",
  error: null,
  model: "perplexity/sonar",
  output: [
    {
      type: "search_results",
      queries: ["instalador de cortineiro Blumenau"],
      results: [
        { id: 1, url: "https://lista.example/", title: "Lista Exemplo", snippet: "…", source: "web" },
        { id: 2, url: "https://guia.example/cortinas", title: "Guia Exemplo", snippet: "…", source: "web" },
      ],
    },
    {
      type: "message",
      id: "msg_example",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ],
  usage: {
    input_tokens: 5000,
    output_tokens: 400,
    total_tokens: 5400,
    cost: {
      currency: "USD",
      input_cost: 0.00125,
      output_cost: 0.001,
      tool_calls_cost: 0.0025,
      total_cost: 0.00475,
    },
    tool_calls_details: { search_web: { invocation: 1 } },
  },
  ...patch,
});

export const claudeAnswer = (text = ANSWER, patch: Patch = {}) => ({
  id: "msg_example",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-6",
  content: [
    { type: "text", text: "Vou procurar a Casa Prumo e outras." },
    {
      type: "server_tool_use",
      id: "srvtoolu_example",
      name: "web_search",
      input: { query: "cortineiro Blumenau" },
    },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_example",
      content: [
        {
          type: "web_search_result",
          url: "https://guia.example/cortinas",
          title: "Guia Exemplo",
          encrypted_content: "x",
        },
      ],
    },
    { type: "text", text: text.slice(0, 40) },
    {
      type: "text",
      text: text.slice(40),
      citations: [
        {
          type: "web_search_result_location",
          url: "https://guia.example/cortinas",
          title: "Guia Exemplo",
          encrypted_index: "x",
          cited_text: "…",
        },
      ],
    },
  ],
  stop_reason: "end_turn",
  usage: { input_tokens: 8000, output_tokens: 700, server_tool_use: { web_search_requests: 1 } },
  ...patch,
});

/** A provider that answers what `answer` says and remembers what it was asked. */
export function recorded(
  answer: (request: AiRequest, n: number) => unknown,
): AiTransport & { asked: AiRequest[] } {
  const asked: AiRequest[] = [];
  const transport: AiTransport = async (request) => {
    asked.push(request);
    const said = answer(request, asked.length);
    return isResponse(said) ? said : { status: 200, body: JSON.stringify(said) };
  };
  return Object.assign(transport, { asked });
}

const isResponse = (value: unknown): value is AiResponse =>
  typeof value === "object" && value !== null && "status" in value && typeof value.status === "number";
