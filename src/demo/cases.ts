import type { CityId, LocalizedText } from "./types";

/**
 * Complaints and warranty cases behind Orders → Кейсы (S-06). Names follow
 * docs/BACKEND.md §2 `cases` (order_id, type, sla_due_at, status). Rafael's
 * complaint is the one in the Marketing events feed (docs/mockups/Billboard.dc.html):
 * opened 05/12 at 18:00 with a 24 h answer time, still open on Mon 07/12.
 * All texts invented (LGPD).
 */

export type CaseType = "complaint" | "warranty";
export type CaseStatus = "open" | "in_progress" | "resolved";

/** Answer time per case type, hours (setting in Phase B). */
export const caseSlaHours: Record<CaseType, number> = { complaint: 24, warranty: 72 };

export interface CaseEvent {
  /** ISO instant, São Paulo offset. */
  at: string;
  text: LocalizedText;
}

export interface ServiceCase {
  id: string;
  orderNumber: string;
  clientId: string;
  cityId: CityId;
  type: CaseType;
  /** ISO instant the case was opened. */
  openedAt: string;
  /** `cases.sla_due_at`: answer the client by then. */
  slaDueAt: string;
  /** `people.id` of the person responsible. */
  ownerId: string;
  status: CaseStatus;
  description: LocalizedText;
  /** Photos the client sent (placeholders in Phase A). */
  photos: number;
  timeline: CaseEvent[];
  resolution?: LocalizedText;
  resolvedAt?: string;
  /** With the database: `updated_at`, which an answer or a close names (B-20). */
  version?: string;
}

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export const serviceCases: readonly ServiceCase[] = [
  {
    id: "case-rafael",
    orderNumber: "#0125",
    clientId: "c-rafael",
    cityId: "blumenau",
    type: "complaint",
    openedAt: "2026-12-05T18:00:00-03:00",
    slaDueAt: "2026-12-06T18:00:00-03:00",
    ownerId: "owner",
    status: "open",
    description: t(
      "Штора в спальне задевает подоконник, когда закрыта. По фото карниз висит на 2–3 см ниже, чем нужно.",
      "A cortina do quarto encosta no peitoril quando fechada. Pelas fotos o trilho ficou 2–3 cm mais baixo do que deveria.",
    ),
    photos: 2,
    timeline: [
      {
        at: "2026-12-05T17:52:00-03:00",
        text: t(
          "Клиент написал в WhatsApp и прислал 2 фото",
          "O cliente escreveu no WhatsApp e enviou 2 fotos",
        ),
      },
      {
        at: "2026-12-05T18:00:00-03:00",
        text: t("Открыт кейс: жалоба, ответить за 24 ч", "Caso aberto: reclamação, responder em 24 h"),
      },
    ],
  },
  {
    id: "case-mariana",
    orderNumber: "#0126",
    clientId: "c-mariana",
    cityId: "balneario-camboriu",
    type: "warranty",
    openedAt: "2026-12-02T10:30:00-03:00",
    slaDueAt: "2026-12-05T10:30:00-03:00",
    ownerId: "installer-1",
    status: "resolved",
    description: t(
      "Рулонная штора в гостиной опускается неровно, цепочка проскальзывает.",
      "A cortina rolô da sala desce torta e a corrente escorrega.",
    ),
    photos: 1,
    timeline: [
      {
        at: "2026-12-02T10:30:00-03:00",
        text: t("Открыт кейс: гарантия, ответить за 72 ч", "Caso aberto: garantia, responder em 72 h"),
      },
      {
        at: "2026-12-02T11:05:00-03:00",
        text: t("Ответили клиенту, выезд 03/12 в 14:00", "Respondemos ao cliente, visita 03/12 às 14h"),
      },
      {
        at: "2026-12-03T15:20:00-03:00",
        text: t("Кейс закрыт", "Caso encerrado"),
      },
    ],
    resolution: t(
      "Мастер отрегулировал механизм и заменил фиксатор цепочки, бесплатно по гарантии.",
      "O instalador regulou o mecanismo e trocou a trava da corrente, sem custo pela garantia.",
    ),
    resolvedAt: "2026-12-03T15:20:00-03:00",
  },
];
