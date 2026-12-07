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
  "metaWhatsapp" | "instagramBot" | "googleAds" | "googleMaps" | "referrals" | "aiAssistants" | "partnersB2b";

export interface MetricsChannel {
  channel: MetricsChannelId;
  spendCents: number | null;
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
