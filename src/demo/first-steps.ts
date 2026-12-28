/**
 * «Первые шаги» of the demo (B-51c): the sprint of Goals (`demo/goals.ts`) and
 * the preparation before it, with its results reached. Invented figures.
 */
import type {
  FirstStepsData,
  StepKeyResult,
  StepObjective,
  StepSprint,
} from "@/features/goals/first-steps-data";
import { isDone, sprintProgress, sprintTitle } from "@/features/goals/first-steps-logic";
import type { KeyResult, LocalizedText } from "./types";
import { objectives } from "./goals";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });
const texts = (text: LocalizedText) => ({ ru: text.ru, pt: text["pt-BR"] });
const step = (kr: KeyResult, later = false): StepKeyResult => ({
  ...kr,
  texts: texts(kr.label),
  metric: null,
  later,
  done: isDone({ ...kr, later }),
});

const objective = (o: Omit<StepObjective, "texts">): StepObjective => ({ ...o, texts: texts(o.title) });

const counted = (s: Omit<StepSprint, "progress">): StepSprint => ({
  ...s,
  progress: sprintProgress(s.objectives),
});

const preparation = counted({
  id: "demo-preparation",
  title: sprintTitle("Подготовка"),
  name: "Подготовка",
  startsOn: "2026-11-05",
  endsOn: "2026-11-25",
  preparation: true,
  objectives: [
    objective({
      id: "p1",
      area: t("Подготовка 1 · Каналы", "Preparação 1 · Canais"),
      title: t(
        "Клиенты и партнёры могут нас найти и написать нам",
        "Clientes e parceiros conseguem nos encontrar e falar conosco",
      ),
      score: 0.9,
      keyResults: [
        step({
          id: "p1-1",
          label: t("Каналы связи работают", "Canais de contato funcionando"),
          current: 3,
          target: 3,
          unit: "count",
        }),
        step({
          id: "p1-2",
          label: t("Работы в портфолио с фото", "Trabalhos no portfólio com fotos"),
          current: 4,
          target: 5,
          unit: "count",
        }),
      ],
    }),
    objective({
      id: "p2",
      area: t("Подготовка 2 · Монтаж", "Preparação 2 · Instalação"),
      title: t("Можем выехать на заказ и сделать его", "Podemos atender um pedido"),
      score: 1,
      keyResults: [
        step({
          id: "p2-1",
          label: t("Инструменты готовы, от нашего списка", "Ferramentas prontas, da nossa lista"),
          current: 100,
          target: 100,
          unit: "percent",
        }),
      ],
    }),
  ],
});

const sprint = counted({
  id: "demo-sprint-1",
  title: sprintTitle("Спринт 1"),
  name: "Спринт 1",
  startsOn: "2026-11-26",
  endsOn: "2027-01-24",
  preparation: false,
  objectives: [
    ...objectives.map((o) => objective({ ...o, keyResults: o.keyResults.map((kr) => step(kr)) })),
    objective({
      id: "later",
      area: t("Позже · Оформление", "Depois · Formalização"),
      title: t("Оплата приходит на счёт компании", "Recebemos na conta da empresa"),
      score: 0,
      keyResults: [
        step(
          {
            id: "later-1",
            label: t("Счёт компании открыт", "Conta da empresa aberta"),
            current: 0,
            target: 1,
            unit: "boolean",
          },
          true,
        ),
      ],
    }),
  ],
});

export const demoFirstSteps: FirstStepsData = {
  today: "2026-12-07",
  sprints: [preparation, sprint],
  source: "demo",
};
