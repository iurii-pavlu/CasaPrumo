/**
 * Planner output on Goals (A-33): the Monday plan draft (S-02, `weekly_plan`)
 * and the Friday review (S-03, `weekly_review`), shaped like
 * `create_task_drafts` in docs/PLANNER_AGENT.md §8 and `ai_drafts` in
 * docs/BACKEND.md §2. Invented demo output: Phase A calls no model.
 *
 * Run cost comes from the same rows as Reports → Расход ИИ (ai-usage.ts):
 * the Planner report on Mon 07/12 is the plan, the one on Fri 04/12 is the
 * review. The model is the "plannerReports" route in Settings → ИИ (A-26).
 */
import { deepFreeze } from "./freeze";
import { planningWeek } from "./goals-week";
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

/** `create_task_drafts` row (PLANNER_AGENT.md §8), titles in RU and PT-BR. */
export interface PlannerTaskDraft {
  id: string;
  /** `people[].id` from company.ts. */
  assigneeId: string;
  /** Key result the task moves. */
  krId: string;
  title: LocalizedText;
  /** ISO date inside the planning week. */
  dueDate: string;
  /** City code, as the Planner respects the city-by-weekday logistics. */
  city: "BLU" | "BC" | "other";
  effortHours: number;
  /** One sentence: which KR this moves and how. */
  why: LocalizedText;
}

export interface PlannerRun {
  /** When the scheduled job ran, São Paulo time with offset. */
  ranAt: string;
  /** Date of the `ai_usage_daily` row that carries the run cost. */
  usageDate: string;
  /** Next scheduled run (BACKEND §5: Mon 07:30 / Fri 16:00). */
  nextRunAt: string;
}

/** Monday 07/12 07:30, plan for the week on Goals (07–13/12). */
export const plannerPlan = deepFreeze({
  run: {
    ranAt: "2026-12-07T07:30:00-03:00",
    usageDate: "2026-12-07",
    nextRunAt: "2026-12-14T07:30:00-03:00",
  } satisfies PlannerRun,
  week: planningWeek,
  drafts: [
    {
      id: "pd1",
      assigneeId: "owner",
      krId: "kr5",
      title: t(
        "Позвонить 3 салонам штор и предложить условия B2B",
        "Ligar para 3 lojas de cortinas e oferecer condições B2B",
      ),
      dueDate: "2026-12-08",
      city: "BLU",
      effortHours: 2,
      why: t(
        "Партнёры 2 из 5: салоны штор чаще всего приводят заказы на карнизы.",
        "Parceiros 2 de 5: lojas de cortinas são as que mais trazem pedidos de trilhos.",
      ),
    },
    {
      id: "pd2",
      assigneeId: "owner",
      krId: "kr6",
      title: t(
        "Сравнить стоимость заявки IG02 и IG03, слабый креатив выключить",
        "Comparar o custo por pedido do IG02 e do IG03 e pausar o mais fraco",
      ),
      dueDate: "2026-12-09",
      city: "other",
      effortHours: 1,
      why: t(
        "Лиды из рекламы 9 из 30: бюджет должен идти в креатив с дешёвой заявкой.",
        "Leads de anúncios 9 de 30: a verba deve ir para o criativo com pedido mais barato.",
      ),
    },
    {
      id: "pd3",
      assigneeId: "owner",
      krId: "kr7",
      title: t(
        "Посчитать юнит-экономику заказа по 7 оплаченным",
        "Calcular a economia unitária com os 7 pedidos pagos",
      ),
      dueDate: "2026-12-11",
      city: "other",
      effortHours: 2,
      why: t(
        "Юнит-экономика ещё не посчитана, а без неё нельзя решать о найме.",
        "A economia unitária ainda não foi calculada, e sem ela não dá para decidir a contratação.",
      ),
    },
    {
      id: "pd4",
      assigneeId: "installer-1",
      krId: "kr1",
      title: t(
        "Вт: 2 монтажа в Блюменау, оплата Pix в день монтажа",
        "Ter: 2 instalações em Blumenau, pagamento Pix no dia",
      ),
      dueDate: "2026-12-08",
      city: "BLU",
      effortHours: 6,
      why: t(
        "Оплаченные заказы 7 из 25: оплата в день монтажа сразу двигает KR.",
        "Pedidos pagos 7 de 25: o pagamento no dia da instalação move o KR na hora.",
      ),
    },
    {
      id: "pd5",
      assigneeId: "installer-1",
      krId: "kr2",
      title: t(
        "Показывать комплект «карниз + подсветка» на каждом выезде в БК",
        "Mostrar o kit «trilho + iluminação» em cada visita em BC",
      ),
      dueDate: "2026-12-10",
      city: "BC",
      effortHours: 1,
      why: t(
        "Средний чек падает к цели R$ 750: комплект держит его выше.",
        "O ticket médio está caindo para a meta de R$ 750: o kit o mantém acima.",
      ),
    },
  ] satisfies PlannerTaskDraft[],
});

/** Values of a KR at the start and at the end of the reviewed week. */
export interface KrWeekValues {
  start: number;
  end: number;
}

/** One insight: fact (number + source) → cause → action → KR (PLANNER_AGENT.md §4.2). */
export interface ReviewInsight {
  id: string;
  krId: string;
  fact: LocalizedText;
  cause: LocalizedText;
  action: LocalizedText;
}

/**
 * Friday 04/12 16:00, review of the week 30/11–06/12. Paid orders and the
 * average ticket are counted from orders (planner-logic.ts); the other KRs
 * keep their week values here, and their end values equal Goals today.
 */
export const fridayReview = deepFreeze({
  run: {
    ranAt: "2026-12-04T16:00:00-03:00",
    usageDate: "2026-12-04",
    nextRunAt: "2026-12-11T16:00:00-03:00",
  } satisfies PlannerRun,
  week: { from: "2026-11-30", to: "2026-12-06" },
  /** KRs not derived from orders. */
  krValues: {
    kr3: { start: 27, end: 31 },
    kr4: { start: 3, end: 4 },
    kr5: { start: 2, end: 2 },
    kr6: { start: 6, end: 9 },
    kr7: { start: 0, end: 0 },
  } satisfies Record<string, KrWeekValues>,
  insights: [
    {
      id: "i1",
      krId: "kr2",
      fact: t(
        "Средний чек упал с R$ 970 до R$ 832 за неделю (заказы, оплаченные Pix).",
        "O ticket médio caiu de R$ 970 para R$ 832 na semana (pedidos pagos via Pix).",
      ),
      cause: t(
        "Больше мелких заказов: сборка кровати и жалюзи без допуслуг.",
        "Mais pedidos pequenos: montagem de cama e persianas sem serviços extras.",
      ),
      action: t(
        "На выезде показывать комплект «карниз + подсветка».",
        "Na visita, mostrar o kit «trilho + iluminação».",
      ),
    },
    {
      id: "i2",
      krId: "kr3",
      fact: t(
        "Конверсия «обращение → смета» выросла с 27% до 31% (воронка, 7 дней).",
        "A conversão «contato → orçamento» subiu de 27% para 31% (funil, 7 dias).",
      ),
      cause: t(
        "Смета в течение часа: с понедельника отвечаем быстрее.",
        "Orçamento em até 1 hora: desde segunda respondemos mais rápido.",
      ),
      action: t(
        "Оставить правило «смета за час» и следить за временем ответа.",
        "Manter a regra «orçamento em 1 hora» e acompanhar o tempo de resposta.",
      ),
    },
    {
      id: "i3",
      krId: "kr5",
      fact: t(
        "Партнёров по-прежнему 2 из 5 (раздел Партнёры).",
        "Continuam 2 de 5 parceiros (seção Parceiros).",
      ),
      cause: t(
        "На неделе не было ни одного звонка новым салонам.",
        "Na semana não houve nenhuma ligação para lojas novas.",
      ),
      action: t(
        "Поставить на понедельник 3 звонка салонам штор.",
        "Agendar 3 ligações para lojas de cortinas na segunda.",
      ),
    },
  ] satisfies ReviewInsight[],
});
