/**
 * The launch plan of docs/OKR.md (B-51): the preparation and the 60-day sprint as objectives and
 * key results, in both languages. `loadLaunchPlan` (./okrs.ts) writes it once into an installation
 * that has no sprint yet; after that the owner edits it in the panel, and the database is what
 * counts. Keep it in step with docs/OKR.md and docs/OKR.ru.md.
 *
 * Targets are in the key result's stored unit: a count, basis points for a percent (2500 = 25 %),
 * centavos for money, 1 for yes.
 */
import type { KeyResult } from "@/demo/types";
import {
  ACTIVE_PARTNERS_METRIC,
  AVERAGE_TICKET_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  IG_ADS_LEADS_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  LISTED_PARTNERS_METRIC,
  PAID_ORDERS_METRIC,
} from "./metric-keys";
import type { BoundMetric } from "./metric-values";

export interface PlanKeyResult {
  ru: string;
  pt: string;
  unit: KeyResult["unit"];
  target: number;
  /** Counted by the panel; absent = the owner marks it. */
  metric?: BoundMetric;
  /** Waits for a third party: shown as «позже», outside every score. */
  later?: true;
}

export interface PlanObjective {
  areaRu: string;
  areaPt: string;
  ru: string;
  pt: string;
  keyResults: readonly PlanKeyResult[];
}

/** Days of the sales sprint, both ends included. */
export const LAUNCH_SPRINT_DAYS = 60;

/** The first day the owner chose (23/12/2026): the sprint runs 10/01 to 10/03/2027. */
export const LAUNCH_SPRINT_START = "2027-01-10";

export const launchPlan: {
  readonly preparation: { name: string; objectives: readonly PlanObjective[] };
  readonly sprint: { name: string; objectives: readonly PlanObjective[] };
} = {
  preparation: {
    name: "Подготовка",
    objectives: [
      {
        areaRu: "Подготовка 1 · Каналы",
        areaPt: "Preparação 1 · Canais",
        ru: "Клиенты и партнёры могут нас найти и написать нам",
        pt: "Clientes e parceiros conseguem nos encontrar e falar conosco",
        keyResults: [
          {
            ru: "Каналы связи работают: WhatsApp с приветствием, Instagram, карточка в Google",
            pt: "Canais de contato funcionando: WhatsApp com saudação, Instagram, perfil no Google",
            unit: "count",
            target: 3,
          },
          {
            ru: "Работы в портфолио с фото до и после",
            pt: "Trabalhos no portfólio com fotos de antes e depois",
            unit: "count",
            target: 5,
          },
          {
            ru: "Дизайнеры и салоны штор в списке партнёров",
            pt: "Designers e lojas de cortinas na lista de parceiros",
            unit: "count",
            target: 30,
            metric: LISTED_PARTNERS_METRIC,
          },
        ],
      },
      {
        areaRu: "Подготовка 2 · Монтаж",
        areaPt: "Preparação 2 · Instalação",
        ru: "Можем выехать на заказ и сделать его по нашему стандарту",
        pt: "Podemos atender um pedido e fazer o serviço no nosso padrão",
        keyResults: [
          {
            ru: "Инструменты готовы, от нашего списка",
            pt: "Ferramentas prontas, da nossa lista",
            unit: "percent",
            target: 10_000,
          },
          {
            ru: "Расходники и защита: на сколько монтажей хватит",
            pt: "Consumíveis e proteção: para quantas instalações dá",
            unit: "count",
            target: 10,
          },
        ],
      },
    ],
  },
  sprint: {
    name: "Спринт 1",
    objectives: [
      {
        areaRu: "Цель 1 · Заказы",
        areaPt: "Meta 1 · Pedidos",
        ru: "25 оплаченных заказов со средним чеком от R$ 750",
        pt: "25 pedidos pagos com ticket médio a partir de R$ 750",
        keyResults: [
          {
            ru: "Оплаченные заказы",
            pt: "Pedidos pagos",
            unit: "count",
            target: 25,
            metric: PAID_ORDERS_METRIC,
          },
          {
            ru: "Средний чек",
            pt: "Ticket médio",
            unit: "moneyCents",
            target: 75_000,
            metric: AVERAGE_TICKET_METRIC,
          },
        ],
      },
      {
        areaRu: "Цель 2 · Воронка",
        areaPt: "Meta 2 · Funil",
        ru: "Обращение в WhatsApp становится согласованной сметой",
        pt: "O contato no WhatsApp vira orçamento aprovado",
        keyResults: [
          {
            ru: "Обращение → согласованная смета",
            pt: "Contato → orçamento aprovado",
            unit: "percent",
            target: 2_500,
            metric: LEAD_TO_AGREED_QUOTE_METRIC,
          },
        ],
      },
      {
        areaRu: "Цель 3 · Репутация",
        areaPt: "Meta 3 · Reputação",
        ru: "Репутация в Google и партнёры",
        pt: "Reputação no Google e parceiros",
        keyResults: [
          {
            ru: "Отзывы 5★",
            pt: "Avaliações 5★",
            unit: "count",
            target: 15,
            metric: FIVE_STAR_REVIEWS_METRIC,
          },
          {
            ru: "Активные партнёры: дизайнеры и салоны",
            pt: "Parceiros ativos: designers e lojas",
            unit: "count",
            target: 5,
            metric: ACTIVE_PARTNERS_METRIC,
          },
        ],
      },
      {
        areaRu: "Цель 4 · Экономика",
        areaPt: "Meta 4 · Economia",
        ru: "До найма знаем, сколько стоит клиент и сколько приносит заказ",
        pt: "Antes de contratar, sabemos quanto custa um cliente e quanto rende um pedido",
        keyResults: [
          {
            ru: "Заявки из рекламы в Instagram для расчёта CAC",
            pt: "Contatos do Instagram Ads para o CAC",
            unit: "count",
            target: 30,
            metric: IG_ADS_LEADS_METRIC,
          },
          {
            ru: "Экономика заказа посчитана: CAC и маржа сравнены",
            pt: "Economia do pedido calculada: CAC e margem comparados",
            unit: "boolean",
            target: 1,
          },
        ],
      },
      {
        areaRu: "Позже · Оформление",
        areaPt: "Depois · Formalização",
        ru: "Компания оформлена и принимает оплату на свой счёт",
        pt: "Empresa formalizada e recebendo na própria conta",
        keyResults: [
          {
            ru: "Регистрация компании (CNPJ) внесена в настройки",
            pt: "Registro da empresa (CNPJ) preenchido nas configurações",
            unit: "boolean",
            target: 1,
            later: true,
          },
          {
            ru: "Счёт компании принимает Pix и карту (Tap to Pay)",
            pt: "A conta da empresa recebe Pix e cartão (Tap to Pay)",
            unit: "count",
            target: 2,
            later: true,
          },
          {
            ru: "Первый счёт за услугу (NFS-e) выписан",
            pt: "Primeira NFS-e emitida",
            unit: "boolean",
            target: 1,
            later: true,
          },
        ],
      },
    ],
  },
};
