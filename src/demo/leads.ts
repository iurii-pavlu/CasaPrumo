/**
 * Demo data for the new-lead form (S-09) and the "К дожиму сегодня" queue
 * (S-08). Names follow docs/BACKEND.md §2: `clients.source`,
 * `campaigns.code`, `follow_ups` (kind retorno_24h / ultimo_72h). Invented,
 * LGPD-safe. Client-facing texts are PT-BR only.
 */
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

/** `clients.source` values offered in the form, with the label shown on the pipeline card. */
export const leadSources = {
  ig_ads: t("IG реклама", "Anúncio IG"),
  google_ads: t("Google Ads", "Google Ads"),
  google_maps: t("Google Maps", "Google Maps"),
  instagram_dm: t("Instagram Direct", "Instagram Direct"),
  site: t("Сайт", "Site"),
  referral: t("Рекомендация", "Indicação"),
  partner: t("Партнёр-дизайнер", "Parceiro designer"),
  ai_assistant: t("ИИ-ассистент", "Assistente de IA"),
  other: t("Другое", "Outro"),
} as const satisfies Record<string, LocalizedText>;
export type LeadSource = keyof typeof leadSources;

/**
 * Codes that are not ad campaigns but still mark the channel: the Instagram
 * Direct bot adds `(IGDM)` to its wa.me text (docs/BACKEND.md §21).
 */
export const extraSourceCodes: Readonly<Record<string, LeadSource>> = { IGDM: "instagram_dm" };

export type FollowUpKind = "retorno_24h" | "ultimo_72h";
export type FollowUpStatus = "pending" | "sent_marked" | "cancelled";

export interface FollowUp {
  id: string;
  orderNumber: string;
  kind: FollowUpKind;
  /** When it becomes due, São Paulo time, inside working hours. */
  dueAt: string;
  status: FollowUpStatus;
  /** ISO date the quote went to the client. */
  quoteSentOn: string;
}

/**
 * Follow-ups of the two quotes awaiting an answer on the pipeline. Carlos's
 * +72 h fell on Sunday and moved to Monday 08:00 (working hours); Ana's +24 h
 * is the reminder shown in her client panel (08/12 10:00).
 */
export const followUps: readonly FollowUp[] = [
  {
    id: "fu-0143-24",
    orderNumber: "#0143",
    kind: "retorno_24h",
    dueAt: "2026-12-04T16:10:00-03:00",
    status: "sent_marked",
    quoteSentOn: "2026-12-03",
  },
  {
    id: "fu-0143-72",
    orderNumber: "#0143",
    kind: "ultimo_72h",
    dueAt: "2026-12-07T08:00:00-03:00",
    status: "pending",
    quoteSentOn: "2026-12-03",
  },
  {
    id: "fu-0142-24",
    orderNumber: "#0142",
    kind: "retorno_24h",
    dueAt: "2026-12-08T10:00:00-03:00",
    status: "pending",
    quoteSentOn: "2026-12-06",
  },
  {
    id: "fu-0142-72",
    orderNumber: "#0142",
    kind: "ultimo_72h",
    dueAt: "2026-12-10T10:00:00-03:00",
    status: "pending",
    quoteSentOn: "2026-12-06",
  },
];

/** PT-BR follow-up texts (`message_templates` /retorno and /ultimo). */
export function followUpText(kind: FollowUpKind, firstName: string): string {
  return kind === "retorno_24h"
    ? `Olá, ${firstName}! Tudo bem? Conseguiu ver o orçamento da Casa Prumo? Se quiser, ajusto algum item ou já reservo um horário para a instalação.`
    : `Olá, ${firstName}! Passando para saber se ainda tem interesse na instalação. O orçamento vale até o fim desta semana e ainda tenho horários livres. Posso reservar um para você?`;
}
