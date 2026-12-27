import type { UnitEconomics } from "@/features/metrics/data";
import type { LocalizedText } from "./types";

/**
 * Metrics, main tab (S-17, docs/mockups/Metrics.dc.html). Window: 7 days
 * 01/12–07/12, all cities. The funnel is `funnel7d` in company.ts.
 * Numbers are the mockup's; the 7-day trend is invented to end at 36% and
 * be 29% a week earlier (+7 p.p.).
 */
export const omtm = {
  agreed: 5,
  leads: 14,
  targetPercent: 25,
  alertBelowPercent: 20,
  changeVsLastWeekPp: 7,
};

/** Rolling 7-day share of leads with an agreed quote, % per day. */
export const omtmTrend: readonly { date: string; percent: number }[] = [
  { date: "2026-11-26", percent: 21 },
  { date: "2026-11-27", percent: 22 },
  { date: "2026-11-28", percent: 24 },
  { date: "2026-11-29", percent: 26 },
  { date: "2026-11-30", percent: 29 },
  { date: "2026-12-01", percent: 28 },
  { date: "2026-12-02", percent: 27 },
  { date: "2026-12-03", percent: 29 },
  { date: "2026-12-04", percent: 31 },
  { date: "2026-12-05", percent: 33 },
  { date: "2026-12-06", percent: 35 },
  { date: "2026-12-07", percent: 36 },
];

export type MetricsChannelId =
  | "metaWhatsapp"
  | "instagramBot"
  | "googleAds"
  | "googleMaps"
  | "referrals"
  | "aiAssistants"
  | "partnersB2b"
  /** The site, campaigns of no listed channel and orders with no known source (C-07). */
  | "other";

export interface MetricsChannel {
  channel: MetricsChannelId;
  /** Null: none was entered (or the channel has no ads). */
  spendCents: number | null;
  /** The last day with spend entered, when that is before yesterday (C-07). */
  spendLate?: string | null;
  dialogs: number;
  leads: number;
  agreed: number;
  paid: number;
  revenueCents: number;
}

export const metricsChannels: readonly MetricsChannel[] = [
  {
    channel: "metaWhatsapp",
    spendCents: 42_000,
    dialogs: 16,
    leads: 7,
    agreed: 2,
    paid: 2,
    revenueCents: 182_500,
  },
  { channel: "instagramBot", spendCents: null, dialogs: 9, leads: 3, agreed: 1, paid: 0, revenueCents: 0 },
  { channel: "googleAds", spendCents: 9_000, dialogs: 3, leads: 2, agreed: 0, paid: 0, revenueCents: 0 },
  { channel: "googleMaps", spendCents: null, dialogs: 2, leads: 1, agreed: 1, paid: 1, revenueCents: 69_000 },
  { channel: "referrals", spendCents: null, dialogs: 1, leads: 1, agreed: 1, paid: 1, revenueCents: 86_500 },
  { channel: "aiAssistants", spendCents: null, dialogs: 0, leads: 0, agreed: 0, paid: 0, revenueCents: 0 },
  { channel: "partnersB2b", spendCents: null, dialogs: 0, leads: 0, agreed: 0, paid: 0, revenueCents: 0 },
];

/** Owner's CAC limits per paid channel (Тревоги и пороги, A-17 edits them). */
export const cacLimitsCents: Partial<Record<MetricsChannelId, number>> = { metaWhatsapp: 15_000 };

export type AlertKind = "threshold" | "anomaly";

export interface MetricsAlert {
  id: string;
  kind: AlertKind;
  title: LocalizedText;
  detail: LocalizedText;
  actions: ("openCampaign" | "discuss" | "createExperiment")[];
}

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export const metricsAlerts: readonly MetricsAlert[] = [
  {
    id: "al-cac-meta",
    kind: "threshold",
    title: t("CAC Meta Ads R$ 210 — выше лимита R$ 150", "CAC Meta Ads R$ 210 — acima do limite de R$ 150"),
    detail: t(
      "3 дня подряд. 2 оплаченных заказа на R$ 420 рекламы.",
      "3 dias seguidos. 2 pedidos pagos para R$ 420 de anúncios.",
    ),
    actions: ["openCampaign", "discuss"],
  },
  {
    id: "al-meta-dialog-cost",
    kind: "anomaly",
    title: t("Цена диалога в Meta R$ 26, норма R$ 18", "Custo por conversa no Meta R$ 26, normal R$ 18"),
    detail: t(
      "На 46% выше среднего за 4 недели. Похоже на декабрьский сезон: CPM растёт перед Natal.",
      "46% acima da média de 4 semanas. Parece a sazonalidade de dezembro: o CPM sobe antes do Natal.",
    ),
    actions: ["discuss"],
  },
  {
    id: "al-direct-bot",
    kind: "anomaly",
    title: t("Бот в Direct довёл до WhatsApp 3 из 9", "O bot do Direct levou 3 de 9 ao WhatsApp"),
    detail: t(
      "6 диалогов оборвались на шаге «пришлите фото».",
      "6 conversas pararam na etapa «envie uma foto».",
    ),
    actions: ["createExperiment"],
  },
];

export type LeadingId =
  "firstReply" | "quoteWithinHour" | "botToWhatsapp" | "installerLoad" | "punctuality" | "warrantyRedo";

/** Leading indicators (6 tiles). `tone` follows the owner's norms. */
export const leadingIndicators: readonly {
  id: LeadingId;
  /** Values for the i18n strings. */
  values: Record<string, number>;
  tone: "good" | "warn";
}[] = [
  { id: "firstReply", values: { minutes: 6, target: 15 }, tone: "good" },
  { id: "quoteWithinHour", values: { done: 9, total: 11, percent: 82 }, tone: "good" },
  { id: "botToWhatsapp", values: { done: 3, total: 9, percent: 33, norm: 50 }, tone: "warn" },
  { id: "installerLoad", values: { done: 13, total: 18, percent: 72 }, tone: "good" },
  { id: "punctuality", values: { done: 12, total: 12, percent: 100 }, tone: "good" },
  { id: "warrantyRedo", values: { count: 0 }, tone: "good" },
];

/* ---------- A-17: AI visibility, experiment, unit economics, sources, thresholds ---------- */

export type AssistantId = "chatgpt" | "gemini" | "perplexity" | "claude";

/**
 * Weekly check of AI assistants (Mon 06:00): 14 questions about installation
 * in Blumenau and BC, asked to each assistant. The engine list is a setting.
 */
export const aiVisibility = {
  checkedAt: "2026-12-07T06:00:00-03:00",
  questions: 14,
  perAssistant: [
    { id: "chatgpt", mentions: 0 },
    { id: "gemini", mentions: 0 },
    { id: "perplexity", mentions: 0 },
    { id: "claude", mentions: 0 },
  ] as { id: AssistantId; mentions: number }[],
  goal: { questions: 2, by: "2027-01-24" },
  /** Invented example names, not real companies. */
  competitors: [
    { name: "Cortinas Exemplo A", mentions: 9 },
    { name: "Persianas Exemplo B", mentions: 7 },
    { name: "Decor Exemplo C", mentions: 5 },
    { name: "Instalações Exemplo D", mentions: 4 },
    { name: "Marido de Aluguel Exemplo E", mentions: 3 },
    { name: "Cortinas Exemplo F", mentions: 2 },
    { name: "Home Exemplo G", mentions: 1 },
  ],
  readiness: [
    { id: "googleBusiness", done: false },
    { id: "site", done: false },
    { id: "reviews", done: false },
    { id: "bingPlaces", done: false },
    { id: "nap", done: true },
  ] as { id: "googleBusiness" | "site" | "reviews" | "bingPlaces" | "nap"; done: boolean }[],
  sampleAnswers: [
    {
      assistant: "chatgpt",
      question: "Quem instala cortineiro em Blumenau?",
      answer:
        "Algumas opções na região: Cortinas Exemplo A e Decor Exemplo C, ambas com avaliações no Google…",
    },
    {
      assistant: "perplexity",
      question: "Instalação de suporte de TV em Balneário Camboriú com nota fiscal",
      answer: "Persianas Exemplo B e Instalações Exemplo D aparecem com bons comentários no Google Maps…",
    },
  ] as { assistant: AssistantId; question: string; answer: string }[],
};

export interface Experiment {
  id: string;
  status: "draft" | "running" | "done";
  title: LocalizedText;
  hypothesis: LocalizedText;
  metric: LocalizedText;
  guardrail: LocalizedText;
  dates: LocalizedText;
  result?: LocalizedText;
}

export const experimentOfWeek: Experiment = {
  id: "exp-direct-photo",
  status: "draft",
  title: t(
    "Фото в боте Direct — по желанию, а не обязательно",
    "Foto no bot do Direct — opcional, não obrigatória",
  ),
  hypothesis: t(
    "Если не требовать фото в Direct, до WhatsApp дойдёт больше людей, а фото они пришлют уже там.",
    "Se não exigirmos foto no Direct, mais pessoas chegam ao WhatsApp e mandam a foto por lá.",
  ),
  metric: t(
    "Бот довёл до WhatsApp: сейчас 33%, ждём 50% и выше",
    "Bot levou ao WhatsApp: hoje 33%, esperamos 50% ou mais",
  ),
  guardrail: t("Заявка → смета не падает ниже 25%", "Pedido → orçamento não cai abaixo de 25%"),
  dates: t(
    "08/12–14/12, решение в пятницу на разборе недели",
    "08/12–14/12, decisão na sexta, na revisão da semana",
  ),
};

export const pastExperiments: readonly Experiment[] = [
  {
    id: "exp-quote-hour",
    status: "done",
    title: t("Смета в течение часа по шаблону", "Orçamento em até 1 hora com modelo"),
    hypothesis: t(
      "Если отправлять смету по шаблону в течение часа, согласований станет больше.",
      "Se o orçamento sair por modelo em até 1 hora, haverá mais aprovações.",
    ),
    metric: t("Заявка → смета: было 22%, стало 29%", "Pedido → orçamento: era 22%, ficou 29%"),
    guardrail: t("Средний чек не ниже R$ 750: R$ 812", "Ticket médio não abaixo de R$ 750: R$ 812"),
    dates: t("26/11–02/12", "26/11–02/12"),
    result: t("Оставили: шаблон стал правилом", "Mantido: o modelo virou regra"),
  },
];

/**
 * Sprint unit economics of one order (S-17). Margin = ticket − installer −
 * consumables − travel − tax. The 7 paid orders are the sprint's
 * (`src/demo/orders.ts`); the spend behind the mockup's CACs (R$ 210 Meta,
 * R$ 128 blended) is invented.
 */
export const unitEconomics: UnitEconomics = {
  paidOrders: 7,
  avgTicketCents: 81_200,
  margin: {
    orders: 7,
    revenueCents: 81_200,
    installerCents: 32_500,
    consumablesCents: 6_000,
    travelCents: 5_800,
    taxCents: 1_200,
    marginCents: 35_700,
  },
  blended: { spendCents: 89_250, paid: 7 },
  channels: [
    { channel: "metaWhatsapp", spendCents: 63_000, paid: 3 },
    { channel: "googleAds", spendCents: 26_250, paid: 0 },
  ],
  marginToCacNorm: 3,
};

export type SourceStatus = "ok" | "manual" | "waiting";

/** Data-source freshness strip. */
export const dataSources: readonly {
  id: string;
  label: string;
  freshness: LocalizedText;
  status: SourceStatus;
}[] = [
  { id: "meta", label: "Meta Ads", freshness: t("сегодня 06:00", "hoje 06:00"), status: "ok" },
  { id: "googleAds", label: "Google Ads", freshness: t("сегодня 06:00", "hoje 06:00"), status: "ok" },
  { id: "ga4", label: "GA4", freshness: t("сегодня 06:00", "hoje 06:00"), status: "ok" },
  {
    id: "manychat",
    label: "ManyChat · Instagram Direct",
    freshness: t("2 мин назад", "há 2 min"),
    status: "ok",
  },
  {
    id: "ai",
    label: "ChatGPT · Gemini · Perplexity · Claude",
    freshness: t("пн 06:00", "seg 06:00"),
    status: "ok",
  },
  { id: "pix", label: "Banco Inter Pix", freshness: t("11:15", "11:15"), status: "ok" },
  {
    id: "whatsapp",
    label: "WhatsApp",
    freshness: t("заявки вносятся вручную", "pedidos lançados à mão"),
    status: "manual",
  },
  {
    id: "gbp",
    label: "Google Business Profile",
    freshness: t("ждём доступ к API", "aguardando acesso à API"),
    status: "waiting",
  },
];

export type ThresholdId = "cacMeta" | "omtmAlert" | "firstReply" | "botToWhatsapp" | "pixWaiting";

/** Owner thresholds behind alerts; edited in «Тревоги и пороги». */
export const thresholds: readonly {
  id: ThresholdId;
  value: number;
  unit: "brl" | "percent" | "minutes" | "hours";
}[] = [
  { id: "cacMeta", value: 150, unit: "brl" },
  { id: "omtmAlert", value: 20, unit: "percent" },
  { id: "firstReply", value: 15, unit: "minutes" },
  { id: "botToWhatsapp", value: 50, unit: "percent" },
  { id: "pixWaiting", value: 24, unit: "hours" },
];

/** Closed alerts of the sprint, for the history list. */
export const closedAlerts: readonly { date: string; title: LocalizedText; resolution: LocalizedText }[] = [
  {
    date: "2026-12-02",
    title: t("Первый ответ 41 мин в субботу", "Primeira resposta 41 min no sábado"),
    resolution: t("Включили автоответ в выходные", "Ativada a resposta automática no fim de semana"),
  },
  {
    date: "2026-11-29",
    title: t("Pix не пришёл 26 ч, заказ #0139", "Pix não chegou em 26 h, pedido #0139"),
    resolution: t("Клиент оплатил после напоминания", "Cliente pagou após o lembrete"),
  },
];
