import type { CityId, LocalizedText } from "./types";

/**
 * Marketing (S-16, docs/mockups/Billboard.dc.html) for last week
 * 30/11–06/12. Blumenau is the mockup's numbers; Balneário Camboriú is
 * invented so that both cities add up to the company figures:
 * 14 leads and 5 sent to a quote (36%, the OMTM on Metrics), 6 orders,
 * revenue R$ 4.870 (finance week) and an average ticket of R$ 812.
 * Orders and revenue are attributed to the lead's channel; an order can
 * close in the week from a lead of an earlier week.
 */
export const marketingPeriod = { from: "2026-11-30", to: "2026-12-06" };

export type ChannelId = "meta" | "googleAds" | "googleMaps" | "referrals" | "partnersB2b";

export interface ChannelWeek {
  channel: ChannelId;
  cityId: CityId;
  /** Ad spend; null for organic channels. */
  spendCents: number | null;
  leads: number;
  /** Leads of this week that reached a quote. */
  quotes: number;
  orders: number;
  revenueCents: number;
}

export const channelWeeks: readonly ChannelWeek[] = [
  {
    channel: "meta",
    cityId: "blumenau",
    spendCents: 21_000,
    leads: 5,
    quotes: 1,
    orders: 1,
    revenueCents: 98_000,
  },
  {
    channel: "googleAds",
    cityId: "blumenau",
    spendCents: 9_000,
    leads: 2,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
  {
    channel: "googleMaps",
    cityId: "blumenau",
    spendCents: null,
    leads: 1,
    quotes: 1,
    orders: 1,
    revenueCents: 69_000,
  },
  {
    channel: "referrals",
    cityId: "blumenau",
    spendCents: null,
    leads: 1,
    quotes: 1,
    orders: 1,
    revenueCents: 86_500,
  },
  {
    channel: "partnersB2b",
    cityId: "blumenau",
    spendCents: null,
    leads: 0,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
  {
    channel: "meta",
    cityId: "balneario-camboriu",
    spendCents: 24_000,
    leads: 3,
    quotes: 1,
    orders: 1,
    revenueCents: 98_000,
  },
  {
    channel: "googleAds",
    cityId: "balneario-camboriu",
    spendCents: 6_000,
    leads: 0,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
  {
    channel: "googleMaps",
    cityId: "balneario-camboriu",
    spendCents: null,
    leads: 1,
    quotes: 1,
    orders: 1,
    revenueCents: 76_500,
  },
  {
    channel: "referrals",
    cityId: "balneario-camboriu",
    spendCents: null,
    leads: 1,
    quotes: 0,
    orders: 1,
    revenueCents: 59_000,
  },
  {
    channel: "partnersB2b",
    cityId: "balneario-camboriu",
    spendCents: null,
    leads: 0,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
];

/** Site analytics (GA4) per city landing page; `aiVisits` came from AI assistants and are in `visits` too. */
export const siteWeeks: readonly {
  cityId: CityId;
  visits: number;
  whatsappClicks: number;
  aiVisits: number;
}[] = [
  { cityId: "blumenau", visits: 212, whatsappClicks: 17, aiVisits: 9 },
  { cityId: "balneario-camboriu", visits: 148, whatsappClicks: 11, aiVisits: 4 },
];

export interface Campaign {
  /** Code in the wa.me link / UTM, e.g. IG03. */
  code: string;
  name: string;
  channel: ChannelId;
  cityId: CityId;
  status: "active" | "paused";
  /** `people[].id` of the contractor who runs the campaign (row-level access, docs/BACKEND.md §7). */
  contractorId: string;
  spendCents: number;
  leads: number;
  /** Leads of this campaign that reached a quote. */
  quotes: number;
  /** Orders and revenue attributed to the campaign's code, as in `ChannelWeek`. */
  orders: number;
  revenueCents: number;
}

/**
 * Ad campaigns; spend, leads, quotes, orders and revenue add up to the Meta
 * and Google Ads rows of `channelWeeks`. One freelancer runs every paid
 * campaign in the demo (`contractor-ads`).
 */
export const campaigns: readonly Campaign[] = [
  {
    code: "IG03",
    name: "Cortineiro embutido · Reels",
    channel: "meta",
    cityId: "blumenau",
    status: "active",
    contractorId: "contractor-ads",
    spendCents: 12_000,
    leads: 3,
    quotes: 1,
    orders: 1,
    revenueCents: 98_000,
  },
  {
    code: "IG02",
    name: "Cortinas sob medida · carrossel",
    channel: "meta",
    cityId: "blumenau",
    status: "active",
    contractorId: "contractor-ads",
    spendCents: 9_000,
    leads: 2,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
  {
    code: "GA01",
    name: "Pesquisa: instalação de cortina Blumenau",
    channel: "googleAds",
    cityId: "blumenau",
    status: "active",
    contractorId: "contractor-ads",
    spendCents: 9_000,
    leads: 2,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
  {
    code: "IG04",
    name: "Persianas · BC · Reels",
    channel: "meta",
    cityId: "balneario-camboriu",
    status: "active",
    contractorId: "contractor-ads",
    spendCents: 24_000,
    leads: 3,
    quotes: 1,
    orders: 1,
    revenueCents: 98_000,
  },
  {
    code: "GA02",
    name: "Pesquisa: suporte de TV BC",
    channel: "googleAds",
    cityId: "balneario-camboriu",
    status: "paused",
    contractorId: "contractor-ads",
    spendCents: 6_000,
    leads: 0,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  },
];

export type SocialNetwork = "instagram" | "facebook" | "googleBusiness";

/** Organic posts last week, both cities (one company profile per network). */
export const socialWeek: readonly {
  network: SocialNetwork;
  posts: number;
  reach: number;
  profileVisits: number;
  dialogs: number;
}[] = [
  { network: "instagram", posts: 3, reach: 4_210, profileVisits: 96, dialogs: 4 },
  { network: "facebook", posts: 2, reach: 820, profileVisits: 11, dialogs: 0 },
  { network: "googleBusiness", posts: 1, reach: 310, profileVisits: 9, dialogs: 1 },
];

export type MarketingEventType = "lead" | "pix" | "risk" | "review" | "complaint";

export interface MarketingEvent {
  id: string;
  type: MarketingEventType;
  /** ISO date. */
  date: string;
  cityId: CityId | null;
  title: LocalizedText;
  detail: LocalizedText;
  /** The record the event opens, shown in a side drawer. */
  record: { title: LocalizedText; rows: { label: LocalizedText; value: LocalizedText }[] };
}

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });
const same = (v: string): LocalizedText => t(v, v);

export const marketingEvents: readonly MarketingEvent[] = [
  {
    id: "ev-lead-marcos",
    type: "lead",
    date: "2026-12-07",
    cityId: "blumenau",
    title: t("Marcos, Vila Nova — карниз в нишу", "Marcos, Vila Nova — cortineiro embutido"),
    detail: t(
      "Instagram реклама, код IG03 в ссылке wa.me",
      "Anúncio no Instagram, código IG03 no link wa.me",
    ),
    record: {
      title: t("Заявка · Marcos", "Pedido · Marcos"),
      rows: [
        { label: t("Статус", "Status"), value: t("Новая заявка", "Novo pedido") },
        { label: t("Город", "Cidade"), value: t("Блуменау, Vila Nova", "Blumenau, Vila Nova") },
        { label: t("Запрос", "Pedido"), value: t("Карниз в нишу, гостиная", "Cortineiro embutido, sala") },
        { label: t("Источник", "Origem"), value: same("Meta Ads · IG03") },
        { label: t("Телефон", "Telefone"), value: same("+55 47 9····-4410") },
      ],
    },
  },
  {
    id: "ev-pix-beatriz",
    type: "pix",
    date: "2026-12-07",
    cityId: "balneario-camboriu",
    title: t("R$ 980 от Beatriz, Балнеариу-Камбориу", "R$ 980 de Beatriz, Balneário Camboriú"),
    detail: t(
      "Заказ закрыт за 2 ч 10 мин, время записано в карточку мастера",
      "Serviço concluído em 2 h 10 min, tempo registrado no cartão do montador",
    ),
    record: {
      title: t("Заказ #0147 · Beatriz", "Pedido #0147 · Beatriz"),
      rows: [
        { label: t("Статус", "Status"), value: t("Оплачен по Pix", "Pago via Pix") },
        { label: t("Работа", "Serviço"), value: same("2 trilhos no cortineiro, 3,2 m cada") },
        { label: t("Сумма", "Valor"), value: same("R$ 980,00") },
        { label: t("Время работы", "Tempo de serviço"), value: t("2 ч 10 мин", "2 h 10 min") },
      ],
    },
  },
  {
    id: "ev-risk-reviews",
    type: "risk",
    date: "2026-12-06",
    cityId: null,
    title: t("KR «15 отзывов 5★»: 4 из 15", "KR «15 avaliações 5★»: 4 de 15"),
    detail: t(
      "Темп ниже плана: нужно 2 отзыва в неделю",
      "Ritmo abaixo do plano: são precisas 2 avaliações por semana",
    ),
    record: {
      title: t("Просьбы об отзыве", "Pedidos de avaliação"),
      rows: [
        { label: same("Fernanda"), value: t("Отзыв уже есть", "Já avaliou") },
        { label: same("Beatriz"), value: t("Оплачено сегодня, отправить ссылку", "Pago hoje, enviar link") },
        { label: same("Lucas"), value: t("Оплачено 03/12, напомнить", "Pago em 03/12, lembrar") },
        { label: same("Gustavo"), value: t("Оплачено 01/12, напомнить", "Pago em 01/12, lembrar") },
      ],
    },
  },
  {
    id: "ev-review-fernanda",
    type: "review",
    date: "2026-12-06",
    cityId: "blumenau",
    title: t("Новый отзыв в Google от Fernanda", "Nova avaliação no Google de Fernanda"),
    detail: t("Заказ: ТВ и полка, Блуменау", "Pedido: TV e prateleira, Blumenau"),
    record: {
      title: t("Отзыв · Fernanda · 5★", "Avaliação · Fernanda · 5★"),
      rows: [
        {
          label: t("Текст", "Texto"),
          value: same("Montagem rápida e tudo limpo no final. Recomendo!"),
        },
        { label: t("Заказ", "Pedido"), value: t("ТВ и полка", "TV e prateleira") },
      ],
    },
  },
  {
    id: "ev-complaint-rafael",
    type: "complaint",
    date: "2026-12-05",
    cityId: "blumenau",
    title: t("Rafael: штора задевает подоконник", "Rafael: a cortina encosta no peitoril"),
    detail: t("Открыт кейс, срок ответа 24 ч", "Caso aberto, prazo de resposta 24 h"),
    record: {
      title: t("Кейс · Rafael", "Caso · Rafael"),
      rows: [
        { label: t("Статус", "Status"), value: t("Открыт", "Aberto") },
        { label: t("Ответить до", "Responder até"), value: same("06/12 · 18:00") },
        { label: t("Телефон", "Telefone"), value: same("+55 47 9····-2650") },
      ],
    },
  },
];
