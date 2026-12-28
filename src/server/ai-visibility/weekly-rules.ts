/**
 * The rules of the weekly check without a database (C-25, docs/BACKEND.md §22.1 and §22.2): which
 * week it is, what is still to ask, and what the owner is told. The three alert rules stand here as
 * plain functions over the weeks' figures, so C-17 can take them over as rows of its table.
 */
import type { AiEngine } from "@/lib/ai-visibility";
import { localDateOf } from "@/lib/dates";

/** `settings.key` of the budget of one week's check, in US cents. */
export const AI_CHECK_CAP_KEY = "marketing.ai_check_cap_usd_cents";
/** US$ 3, the owner's decision of 27/12/2026 (docs/plans/phase-c.md §7.5). */
export const DEFAULT_CAP_USD_CENTS = 300;
export const MICROS_PER_CENT = 10_000;

/** The Monday of an instant's São Paulo week, as an ISO date. */
export function weekStartOf(at: Date): string {
  const day = new Date(`${localDateOf(at)}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** What is still to ask, one question to every assistant before the next, so a stop is fair to all. */
export function questionsToAsk<P extends { id: string }, A extends { engine: AiEngine }>(
  prompts: readonly P[],
  assistants: readonly A[],
  asked: ReadonlySet<string>,
): { prompt: P; assistant: A }[] {
  return prompts.flatMap((prompt) =>
    assistants
      .filter(({ engine }) => !asked.has(askedKey(engine, prompt.id)))
      .map((assistant) => ({ prompt, assistant })),
  );
}

export const askedKey = (engine: string, promptId: string) => `${engine}:${promptId}`;

// ── Alerts (§22.2) ──

export type AiAlertRule = "first_mention" | "rate_zero" | "new_competitor";

/** Answers of a week that make a competitor worth a message. */
export const COMPETITOR_MIN_ANSWERS = 3;
/** Weeks in a row above zero before a fall to zero is news. */
export const WEEKS_ABOVE_ZERO = 2;

export interface WeekFigures {
  answers: number;
  mentions: number;
  /** Every question was answered. */
  complete: boolean;
  /** The other companies, once per answer that names them. */
  competitors: readonly string[];
}

export type AiAlert =
  | { rule: "first_mention"; mentions: number; answers: number }
  | { rule: "rate_zero"; answers: number }
  | { rule: "new_competitor"; names: string[] };

const companyKey = (name: string) => name.replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");

/** Companies named in at least three answers of the week, most named first. */
function oftenNamed(week: WeekFigures): Map<string, { name: string; times: number }> {
  const counts = new Map<string, { name: string; times: number }>();
  for (const name of week.competitors) {
    const found = counts.get(companyKey(name)) ?? { name, times: 0 };
    found.times += 1;
    counts.set(companyKey(name), found);
  }
  return new Map(
    [...counts]
      .filter(([, c]) => c.times >= COMPETITOR_MIN_ANSWERS)
      .sort(([, a], [, b]) => b.times - a.times),
  );
}

/**
 * What this week has to tell. `earlier` are the weeks before it, newest first; `namedBefore` is
 * whether any earlier answer, a phone check's included, has ever named us.
 */
export function weekAlerts(
  week: WeekFigures,
  earlier: readonly WeekFigures[],
  namedBefore: boolean,
): AiAlert[] {
  const alerts: AiAlert[] = [];
  if (week.mentions > 0 && !namedBefore)
    alerts.push({ rule: "first_mention", mentions: week.mentions, answers: week.answers });
  // Only a whole week can say «nobody»: the missing answers may be the ones that name us.
  const before = earlier.slice(0, WEEKS_ABOVE_ZERO);
  if (
    week.complete &&
    week.mentions === 0 &&
    before.length === WEEKS_ABOVE_ZERO &&
    before.every((w) => w.mentions > 0)
  )
    alerts.push({ rule: "rate_zero", answers: week.answers });
  // In the first week everybody would be new.
  if (earlier.length > 0) {
    const known = new Set(earlier.flatMap((w) => [...oftenNamed(w).keys()]));
    const names = [...oftenNamed(week)].filter(([key]) => !known.has(key)).map(([, c]) => c.name);
    if (names.length > 0) alerts.push({ rule: "new_competitor", names: names.slice(0, 5) });
  }
  return alerts;
}

/** The owner's message. The names come from the assistants' answers: plain words, no links (read-answer.ts). */
export function aiAlertTexts(alert: AiAlert): Record<"ru" | "pt-BR", string> {
  switch (alert.rule) {
    case "first_mention":
      return {
        ru: `Casa Prumo: ИИ-ассистент впервые посоветовал нас! Ответов с нашим именем: ${alert.mentions} из ${alert.answers}. Подробности в «Метриках», «Видимость в ИИ».`,
        "pt-BR": `Casa Prumo: um assistente de IA nos recomendou pela primeira vez! Respostas com o nosso nome: ${alert.mentions} de ${alert.answers}. Detalhes em Métricas, «Visibilidade em IA».`,
      };
    case "rate_zero":
      return {
        ru: `Casa Prumo: на этой неделе ИИ-ассистенты нас не назвали ни разу (ответов: ${alert.answers}), хотя две недели до этого называли. Посмотрите «Метрики», «Видимость в ИИ».`,
        "pt-BR": `Casa Prumo: nesta semana nenhum assistente de IA nos citou (respostas: ${alert.answers}), embora nas duas semanas anteriores citassem. Veja Métricas, «Visibilidade em IA».`,
      };
    case "new_competitor": {
      const names = alert.names.join(", ");
      return {
        ru: `Casa Prumo: ИИ-ассистенты стали часто советовать других, каждого не меньше чем в ${COMPETITOR_MIN_ANSWERS} ответах за неделю: ${names}. Подробности в «Метриках», «Видимость в ИИ».`,
        "pt-BR": `Casa Prumo: os assistentes de IA passaram a recomendar outros com frequência, cada um em pelo menos ${COMPETITOR_MIN_ANSWERS} respostas na semana: ${names}. Detalhes em Métricas, «Visibilidade em IA».`,
      };
    }
  }
}
