import type { Objective } from "./types";

const t = (ru: string, pt: string) => ({ ru, "pt-BR": pt });

/** The four sprint objectives of Goals (docs/mockups/Main.dc.html). */
export const objectives: readonly Objective[] = [
  {
    id: "o1",
    area: t("Цель 1 · Заказы", "Meta 1 · Pedidos"),
    title: t(
      "25 оплаченных заказов со средним чеком от R$ 750",
      "25 pedidos pagos com ticket médio a partir de R$ 750",
    ),
    score: 0.64,
    keyResults: [
      { id: "kr1", label: t("Оплаченные заказы", "Pedidos pagos"), current: 7, target: 25, unit: "count" },
      {
        id: "kr2",
        label: t("Средний чек", "Ticket médio"),
        current: 81_200,
        target: 75_000,
        unit: "moneyCents",
      },
    ],
  },
  {
    id: "o2",
    area: t("Цель 2 · Воронка", "Meta 2 · Funil"),
    title: t("Конверсия из WhatsApp в смету от 25%", "Conversão de WhatsApp em orçamento a partir de 25%"),
    score: 1,
    keyResults: [
      {
        id: "kr3",
        label: t("Обращение → смета", "Contato → orçamento"),
        current: 31,
        target: 25,
        unit: "percent",
      },
    ],
  },
  {
    id: "o3",
    area: t("Цель 3 · Репутация", "Meta 3 · Reputação"),
    title: t("15 отзывов 5.0 в Google и 5 партнёров", "15 avaliações 5.0 no Google e 5 parceiros"),
    score: 0.33,
    keyResults: [
      { id: "kr4", label: t("Отзывы 5★", "Avaliações 5★"), current: 4, target: 15, unit: "count" },
      {
        id: "kr5",
        label: t("Партнёры: дизайнеры и салоны", "Parceiros: designers e lojas"),
        current: 2,
        target: 5,
        unit: "count",
      },
    ],
  },
  {
    id: "o4",
    area: t("Цель 4 · Экономика", "Meta 4 · Economia"),
    title: t(
      "CAC в Instagram Ads и юнит-экономика до найма",
      "CAC no Instagram Ads e economia unitária antes de contratar",
    ),
    score: 0.15,
    keyResults: [
      {
        id: "kr6",
        label: t("Лиды из рекламы для расчёта CAC", "Leads de anúncios para o CAC"),
        current: 9,
        target: 30,
        unit: "count",
      },
      {
        id: "kr7",
        label: t("Юнит-экономика заказа посчитана", "Economia unitária calculada"),
        current: 0,
        target: 1,
        unit: "boolean",
      },
    ],
  },
];
