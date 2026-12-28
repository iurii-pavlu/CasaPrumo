/**
 * The AI visibility card of the demo (S-17, mockup Metrics): 14 questions asked to four assistants,
 * none of which names Casa Prumo yet, and a weekly check that its budget stopped at the last question. The companies and answers are invented.
 */
import {
  aiEngines,
  DEFAULT_CAP_USD_CENTS,
  emptyReadiness,
  type AiAnswer,
  type AiAutoCheckSettings,
  type AiVisibilityData,
} from "@/lib/ai-visibility";
import { enginePresets } from "@/server/ai-engines/presets";
import { startingPrompts } from "@/server/ai-visibility/starting-prompts";
import { company } from "./company";

const checkedAt = "2026-12-07T06:00:00-03:00";

const prompts = startingPrompts.map((p, i) => ({ ...p, id: `demo-${i + 1}`, active: true, version: "" }));

const answer = (n: number, patch: Partial<AiAnswer>): AiAnswer => ({
  id: `demo-answer-${n}`,
  promptId: prompts[n].id,
  engine: "chatgpt",
  question: prompts[n].text,
  mentioned: false,
  position: null,
  competitors: [],
  excerpt: null,
  checkedAt,
  hasScreenshot: false,
  ...patch,
});

export const demoAiVisibility: AiVisibilityData = {
  onServer: false,
  today: company.today,
  prompts,
  round: {
    lastCheckedAt: checkedAt,
    engines: aiEngines.map((engine) => ({ engine, mentions: 0, answers: prompts.length })),
    competitors: [
      { name: "Cortinas Exemplo A", mentions: 9 },
      { name: "Persianas Exemplo B", mentions: 7 },
      { name: "Decor Exemplo C", mentions: 5 },
      { name: "Instalações Exemplo D", mentions: 4 },
      { name: "Marido de Aluguel Exemplo E", mentions: 3 },
      { name: "Cortinas Exemplo F", mentions: 2 },
      { name: "Home Exemplo G", mentions: 1 },
    ],
    answers: [
      answer(0, {
        competitors: ["Cortinas Exemplo A", "Decor Exemplo C"],
        excerpt:
          "Algumas opções na região: Cortinas Exemplo A e Decor Exemplo C, ambas com avaliações no Google…",
      }),
      answer(5, {
        engine: "perplexity",
        competitors: ["Persianas Exemplo B", "Instalações Exemplo D"],
        excerpt: "Persianas Exemplo B e Instalações Exemplo D aparecem com bons comentários no Google Maps…",
      }),
    ],
  },
  previous: null,
  readiness: {
    marks: { ...emptyReadiness, sameDetails: "2026-12-01" },
    reviews: { count: 0, target: 15 },
  },
  auto: {
    on: ["chatgpt", "perplexity"],
    week: {
      weekStart: "2026-12-07",
      status: "incomplete",
      stopReason: "cost_cap",
      engines: [
        { engine: "chatgpt", mentions: 1, answers: 14, planned: 14, error: null },
        { engine: "perplexity", mentions: 0, answers: 13, planned: 14, error: null },
      ],
      competitors: [
        { name: "Cortinas Exemplo A", mentions: 11 },
        { name: "Persianas Exemplo B", mentions: 6 },
        { name: "Decor Exemplo C", mentions: 3 },
      ],
      answers: [
        answer(2, {
          id: "demo-auto-1",
          mentioned: true,
          position: 3,
          competitors: ["Cortinas Exemplo A", "Decor Exemplo C"],
          excerpt: "1. Cortinas Exemplo A… 3. Casa Prumo, instalação de cortineiro com hora marcada…",
          cited: ["https://guia.example/cortinas-blumenau", "https://cortinas-a.example/"],
        }),
        answer(5, {
          id: "demo-auto-2",
          engine: "perplexity",
          competitors: ["Persianas Exemplo B"],
          excerpt: "Persianas Exemplo B aparece com bons comentários dos clientes…",
          cited: ["https://guia.example/persianas"],
        }),
      ],
    },
    previous: { weekStart: "2026-11-30", mentions: 0, answers: 28 },
  },
};

/** Settings → «Маркетинг» of the demo: no key is saved, so every assistant is off. */
export const demoAutoCheckSettings: AiAutoCheckSettings = {
  engines: enginePresets.map(({ engine, model, inputCentsPerMtok, outputCentsPerMtok, searchCentsPerK }) => ({
    engine,
    model,
    keyLast4: null,
    enabled: false,
    inputCentsPerMtok,
    outputCentsPerMtok,
    searchCentsPerK,
  })),
  capUsdCents: DEFAULT_CAP_USD_CENTS,
  lastWeek: null,
};
