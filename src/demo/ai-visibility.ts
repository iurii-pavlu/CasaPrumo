/**
 * The AI visibility card of the demo (S-17, mockup Metrics): 14 questions asked to four assistants,
 * none of which names Casa Prumo yet. The companies and answers are invented.
 */
import { aiEngines, emptyReadiness, type AiAnswer, type AiVisibilityData } from "@/lib/ai-visibility";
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
};
