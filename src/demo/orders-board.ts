/**
 * Extra demo data for the Orders pipeline and client drawer (A-10, S-04):
 * the "next step" lines on the cards and the client profile shown in the
 * drawer (docs/mockups/Market.dc.html). Invented, LGPD-safe.
 */
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export interface CardLine {
  text: LocalizedText;
  /** Green for a received payment, as in the mockup. */
  tone?: "success";
}

/** Card line under the job when it differs from the lead source, by order number. */
export const cardLines: Readonly<Record<string, CardLine>> = {
  "#0142": { text: t("IG реклама · ступень +20%", "Anúncio IG · degrau +20%") },
  "#0144": { text: t("Архитектор · ср 10:00", "Arquiteto · qua 10:00") },
  "#0145": { text: t("Пт 09:00 · пропуск готов", "Sex 09:00 · acesso liberado") },
  "#0146": { text: t("Пт 13:30 · ждём пропуск", "Sex 13:30 · aguardando acesso") },
  "#0131": { text: t("Pix получен · отзыв 5★", "Pix recebido · avaliação 5★"), tone: "success" },
};

/** Refusal reasons (docs/PLANNER_DEV.md Appendix A). */
export const refusalReasons = [
  "too_expensive",
  "chose_another",
  "postponed",
  "timing",
  "not_our_profile",
  "no_reply",
] as const;
export type RefusalReason = (typeof refusalReasons)[number];

export interface ClientProfile {
  address?: string;
  accessStatus?: "cleared" | "pending" | "house";
  walls?: LocalizedText;
  /** Ceiling height in centimetres. */
  ceilingCm?: number;
  source?: LocalizedText;
  /**
   * ISO date the client agreed to mailings; null = no consent. Seed clients
   * keep it in `clientRecords` (src/demo/clients.ts); set here by the new-lead form.
   */
  consentSince?: string | null;
  /** Birthday "MM-DD" (from `clientRecords`). */
  birthday?: string;
  firstOrder?: boolean;
  /** Owner-only margin estimate of the open order. */
  margin?: { cents: number; percent: number };
  /** Automatic reminder to the client, São Paulo local time. */
  reminderAt?: string;
  note?: LocalizedText;
  /** Date of the last status change of the open order, ISO. */
  statusSince?: string;
}

/** Drawer details by client id; clients without an entry show the basics. */
export const clientProfiles: Readonly<Record<string, ClientProfile>> = {
  "c-ana": {
    address: "Ed. Atlântico Sul, apto 1802",
    accessStatus: "pending",
    walls: t("Бетон · ГКЛ-потолок с нишей", "Concreto · forro de gesso com cortineiro"),
    ceilingCm: 270,
    source: t("Instagram реклама · IG03", "Anúncio Instagram · IG03"),
    firstOrder: true,
    margin: { cents: 51_700, percent: 44 },
    reminderAt: "2026-12-08T10:00",
    note: t(
      "хочет монтаж до 15/12, ждёт гостей. Шторы уже куплены.",
      "quer a instalação até 15/12, vai receber visitas. As cortinas já foram compradas.",
    ),
    statusSince: "2026-12-06",
  },
};

/** The client the drawer shows when Orders opens on a desktop (as in the mockup). */
export const defaultSelectedClientId = "c-ana";
