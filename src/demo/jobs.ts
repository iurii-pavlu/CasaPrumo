/**
 * Jobs schedule for the owner (S-11, S-12): the installer's week Mon 07/12 –
 * Sat 12/12. One source for the owner's week grid, the job card and the
 * installer's 7-day agenda (`installerAgenda` is derived from it).
 * Load "13 из 18 слотов" must agree with Metrics (leading indicators).
 * Names follow docs/BACKEND.md §2 (`jobs`, `orders.scheduled_at`).
 * ASSUMPTION: only #0145 and #0146 are on the Orders board; the other jobs'
 * orders are outside the board snapshot (as with the installer's day, A-12).
 * All clients, places and amounts are invented (LGPD).
 */
import type { GeoPoint } from "@/lib/geo";
import type { AccessStatus, ChecklistItemId, CityId, LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

/** Working week shown on the schedule: Mon–Sat, three slots a day per installer. */
export const jobsWeek = {
  from: "2026-12-07",
  days: 6,
  slotsPerDay: 3,
} as const;

/** Day slots: before 12:00, 12:00–16:00, from 16:00. */
export const jobSlots = ["morning", "afternoon", "evening"] as const;
export type JobSlot = (typeof jobSlots)[number];

/** Start time offered when a job is moved into a slot. */
export const slotStartTime: Record<JobSlot, string> = {
  morning: "09:00",
  afternoon: "14:00",
  evening: "16:30",
};

/**
 * Owner-facing job state: planned → in progress → finished and waiting for
 * the Pix → paid (docs/BACKEND.md §4.4).
 */
export type JobStatus = "scheduled" | "in_progress" | "awaiting_pix" | "paid";

/** Review request after payment (+2 h, BACKEND.md §4.4); `received` once the review came (B-26b). */
export type ReviewStatus = "not_yet" | "sent" | "received";

export interface ScheduledJob {
  id: string;
  orderNumber: string;
  installerId: string;
  /** ISO date. */
  date: string;
  /** Local start time HH:mm. */
  time: string;
  /** Planned length in minutes. */
  plannedMinutes: number;
  cityId: CityId;
  district: string;
  /** Building and unit, or street for a house. */
  place: string;
  clientFirstName: string;
  /** The client's point on the map (MAP-1); null when nobody entered it. */
  point?: GeoPoint | null;
  /** What the navigator looks for (`mapsTarget`, MAP-3); null when no address is known. */
  target?: string | null;
  accessStatus: AccessStatus;
  title: LocalizedText;
  /** Order amount = Pix charge. */
  amountCents: number;
  status: JobStatus;
  /** Brief for the installer: what, on which surface, with which anchors. */
  brief: { service: LocalizedText; surface: LocalizedText; anchors: LocalizedText };
  /** Checklist items ticked by the installer. */
  checklistDone: ChecklistItemId[];
  /** Local times HH:mm (`jobs.started_at`, `jobs.finished_at`). */
  startedAt?: string;
  finishedAt?: string;
  /** `jobs.photos_before`, `jobs.photos_after`. */
  photos: { before: number; after: number };
  /** With the database: the stored photos' ids, shown from `/api/jobs/<id>/photos/<file>` (B-21b). */
  photoIds?: { before: string[]; after: string[] };
  /** Materials written off from the installer's stock (ids of `installerStock`). */
  consumables: { itemId: string; qty: number }[];
  /** Local time the Pix was confirmed. */
  paidAt?: string;
  review: ReviewStatus;
  /** Local time the review request was sent. */
  reviewSentAt?: string;
  /** With the database: the order's id, for «Попросить отзыв» and «Отзыв получен» (B-26b). */
  orderId?: string;
  /** With the database: the visit's exact time, named back to the server by «Перенести» (B1b). */
  scheduledAtIso?: string;
  /** With the database, for the owner and a manager: the order's installers, the lead first (B1b). */
  team?: { userId: string; shareBp: number }[];
  /** With the database: the stars of the review that came back. */
  reviewRating?: number;
  /** With the database: when a planned request is due, local "dd/mm hh:mm". */
  reviewDueAt?: string;
}

export const checklistItems: readonly ChecklistItemId[] = ["vacuum", "floorProtection", "photos"];

export const scheduledJobs: readonly ScheduledJob[] = [
  // Mon 07/12: the installer's day (src/demo/installer.ts installerJobsToday).
  {
    id: "j-0147",
    orderNumber: "#0147",
    installerId: "installer-1",
    date: "2026-12-07",
    time: "09:00",
    plannedMinutes: 120,
    cityId: "balneario-camboriu",
    district: "Centro",
    place: "Ed. Mar Azul, apto 1204",
    clientFirstName: "Beatriz",
    accessStatus: "cleared",
    title: t("2 карниза в нишу", "2 trilhos no cortineiro"),
    amountCents: 98_000,
    status: "paid",
    brief: {
      service: t("2 карниза в нишу, по 3,2 м", "2 trilhos no cortineiro, 3,2 m cada"),
      surface: t("ГКЛ-потолок с нишей", "forro de gesso com cortineiro"),
      anchors: t("дюбели Fischer Duopower 6 мм", "buchas Fischer Duopower 6 mm"),
    },
    checklistDone: ["vacuum", "floorProtection", "photos"],
    startedAt: "09:02",
    finishedAt: "11:12",
    photos: { before: 3, after: 4 },
    consumables: [
      { itemId: "anchor-duopower-6", qty: 12 },
      { itemId: "shoe-covers", qty: 1 },
    ],
    paidAt: "11:15",
    review: "sent",
    reviewSentAt: "13:15",
  },
  {
    id: "j-0148",
    orderNumber: "#0148",
    installerId: "installer-1",
    date: "2026-12-07",
    time: "14:00",
    plannedMinutes: 120,
    cityId: "balneario-camboriu",
    district: "Pioneiros",
    place: "Res. Jardim Atlântico, apto 702",
    clientFirstName: "Cláudia",
    accessStatus: "pending",
    title: t("Жалюзи, 3 окна", "Persianas, 3 janelas"),
    amountCents: 84_000,
    status: "awaiting_pix",
    brief: {
      service: t("3 рулонные шторы в проём окна", "3 persianas rolô no vão da janela"),
      surface: t("бетон без отделки", "concreto aparente"),
      anchors: t("дюбели S6 и саморезы 4,2 × 40", "buchas S6 e parafusos 4,2 × 40"),
    },
    checklistDone: ["vacuum", "floorProtection", "photos"],
    startedAt: "14:05",
    finishedAt: "16:02",
    photos: { before: 2, after: 3 },
    consumables: [
      { itemId: "anchor-s6", qty: 12 },
      { itemId: "screw-42x40", qty: 12 },
      { itemId: "shoe-covers", qty: 1 },
    ],
    review: "not_yet",
  },
  {
    id: "j-0149",
    orderNumber: "#0149",
    installerId: "installer-1",
    date: "2026-12-07",
    time: "16:30",
    plannedMinutes: 90,
    cityId: "balneario-camboriu",
    district: "Ariribá",
    place: "Rua das Gaivotas, 318",
    clientFirstName: "Thiago",
    accessStatus: "house",
    title: t('ТВ 55" на стену', 'TV 55" na parede'),
    amountCents: 45_000,
    status: "in_progress",
    brief: {
      service: t(
        'фиксированный кронштейн для ТВ 55" и прокладка кабелей',
        'suporte fixo para TV 55" e passagem de cabos',
      ),
      surface: t("стена из ГКЛ с усилением", "parede de drywall com reforço"),
      anchors: t("откидные дюбели 8 мм", "buchas basculantes 8 mm"),
    },
    checklistDone: ["floorProtection"],
    startedAt: "16:41",
    photos: { before: 2, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  // Tue 08/12
  {
    id: "j-0132",
    orderNumber: "#0132",
    installerId: "installer-1",
    date: "2026-12-08",
    time: "09:30",
    plannedMinutes: 90,
    cityId: "balneario-camboriu",
    district: "Centro",
    place: "Ed. Costa Verde, apto 503",
    clientFirstName: "Sofia",
    accessStatus: "cleared",
    title: t("Карниз в нишу, гостиная", "Trilho no cortineiro, sala"),
    amountCents: 62_000,
    status: "scheduled",
    brief: {
      service: t("карниз в нишу 3,8 м, гостиная", "trilho no cortineiro 3,8 m, sala"),
      surface: t("ГКЛ-потолок с нишей", "forro de gesso com cortineiro"),
      anchors: t("дюбели Fischer Duopower 6 мм", "buchas Fischer Duopower 6 mm"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  {
    id: "j-0133",
    orderNumber: "#0133",
    installerId: "installer-1",
    date: "2026-12-08",
    time: "15:00",
    plannedMinutes: 90,
    cityId: "balneario-camboriu",
    district: "Pioneiros",
    place: "Ed. Porto Belo, apto 1101",
    clientFirstName: "Daniel",
    accessStatus: "cleared",
    title: t("Жалюзи, 2 окна", "Persianas, 2 janelas"),
    amountCents: 58_000,
    status: "scheduled",
    brief: {
      service: t("2 рулонные шторы на раму", "2 persianas rolô na esquadria"),
      surface: t("алюминиевая рама", "esquadria de alumínio"),
      anchors: t("саморезы 4,2 × 40", "parafusos 4,2 × 40"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  // Wed 09/12: Blumenau route day
  {
    id: "j-0134",
    orderNumber: "#0134",
    installerId: "installer-1",
    date: "2026-12-09",
    time: "10:00",
    plannedMinutes: 120,
    cityId: "blumenau",
    district: "Victor Konder",
    place: "Ed. Vale do Itajaí, apto 302",
    clientFirstName: "Gabriela",
    accessStatus: "pending",
    title: t("Штанги для штор, 2 спальни", "Varão de cortina, 2 quartos"),
    amountCents: 74_000,
    status: "scheduled",
    brief: {
      service: t("2 штанги для штор по 2,4 м", "2 varões de cortina, 2,4 m cada"),
      surface: t("кирпич под штукатуркой", "alvenaria rebocada"),
      anchors: t("дюбели S6 и саморезы 4,2 × 40", "buchas S6 e parafusos 4,2 × 40"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  {
    id: "j-0135",
    orderNumber: "#0135",
    installerId: "installer-1",
    date: "2026-12-09",
    time: "14:30",
    plannedMinutes: 120,
    cityId: "blumenau",
    district: "Garcia",
    place: "Rua Amazonas, 1450",
    clientFirstName: "Felipe",
    accessStatus: "house",
    title: t("Полки и ТВ-панель", "Prateleiras e painel de TV"),
    amountCents: 96_000,
    status: "scheduled",
    brief: {
      service: t("3 полки и ТВ-панель 1,8 м", "3 prateleiras e painel de TV 1,8 m"),
      surface: t("кирпич под штукатуркой", "alvenaria rebocada"),
      anchors: t("дюбели S6", "buchas S6"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  // Thu 10/12: Blumenau
  {
    id: "j-0136",
    orderNumber: "#0136",
    installerId: "installer-1",
    date: "2026-12-10",
    time: "09:00",
    plannedMinutes: 120,
    cityId: "blumenau",
    district: "Itoupava Seca",
    place: "Ed. Bela Vista, apto 804",
    clientFirstName: "Renata",
    accessStatus: "cleared",
    title: t("3 карниза в нишу", "3 trilhos no cortineiro"),
    amountCents: 105_000,
    status: "scheduled",
    brief: {
      service: t("3 карниза в нишу, 2,6–3,4 м", "3 trilhos no cortineiro, 2,6–3,4 m"),
      surface: t("ГКЛ-потолок с нишей", "forro de gesso com cortineiro"),
      anchors: t("дюбели Fischer Duopower 6 мм", "buchas Fischer Duopower 6 mm"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  {
    id: "j-0137",
    orderNumber: "#0137",
    installerId: "installer-1",
    date: "2026-12-10",
    time: "14:00",
    plannedMinutes: 90,
    cityId: "blumenau",
    district: "Velha",
    place: "Rua Hermann Huscher, 820",
    clientFirstName: "Marcelo",
    accessStatus: "house",
    title: t("Зеркало и полка в ванной", "Espelho e prateleira no banheiro"),
    amountCents: 52_000,
    status: "scheduled",
    brief: {
      service: t("зеркало 80 × 60 и стеклянная полка", "espelho 80 × 60 e prateleira de vidro"),
      surface: t("керамогранит", "porcelanato"),
      anchors: t("дюбели S6, сверло по керамограниту", "buchas S6, broca para porcelanato"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  // Fri 11/12: Orders board, column «Монтаж в графике»
  {
    id: "j-0145",
    orderNumber: "#0145",
    installerId: "installer-1",
    date: "2026-12-11",
    time: "09:00",
    plannedMinutes: 120,
    cityId: "balneario-camboriu",
    district: "Barra Sul",
    place: "Ed. Brisa do Mar, apto 1503",
    clientFirstName: "Juliana",
    accessStatus: "cleared",
    title: t("2 карниза в нишу", "2 trilhos no cortineiro"),
    amountCents: 98_000,
    status: "scheduled",
    brief: {
      service: t("2 карниза в нишу, по 3 м", "2 trilhos no cortineiro, 3 m cada"),
      surface: t("ГКЛ-потолок с нишей", "forro de gesso com cortineiro"),
      anchors: t("дюбели Fischer Duopower 6 мм", "buchas Fischer Duopower 6 mm"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  {
    id: "j-0146",
    orderNumber: "#0146",
    installerId: "installer-1",
    date: "2026-12-11",
    time: "13:30",
    plannedMinutes: 120,
    cityId: "balneario-camboriu",
    district: "Centro",
    place: "Ed. Solar das Ondas, apto 901",
    clientFirstName: "Roberto",
    accessStatus: "pending",
    title: t("Жалюзи, 4 окна", "Persianas, 4 janelas"),
    amountCents: 81_000,
    status: "scheduled",
    brief: {
      service: t("4 рулонные шторы в проём окна", "4 persianas rolô no vão da janela"),
      surface: t("бетон без отделки", "concreto aparente"),
      anchors: t("дюбели S6 и саморезы 4,2 × 40", "buchas S6 e parafusos 4,2 × 40"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  // Sat 12/12
  {
    id: "j-0140",
    orderNumber: "#0140",
    installerId: "installer-1",
    date: "2026-12-12",
    time: "09:00",
    plannedMinutes: 150,
    cityId: "balneario-camboriu",
    district: "Nações",
    place: "Ed. Ilha Bela, apto 404",
    clientFirstName: "Bruno",
    accessStatus: "pending",
    title: t("Полки и ниши", "Prateleiras e nichos"),
    amountCents: 88_000,
    status: "scheduled",
    brief: {
      service: t("4 полки и 2 ниши", "4 prateleiras e 2 nichos"),
      surface: t("кирпич под штукатуркой", "alvenaria rebocada"),
      anchors: t("дюбели S6", "buchas S6"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
  {
    id: "j-0141",
    orderNumber: "#0141",
    installerId: "installer-1",
    date: "2026-12-12",
    time: "14:00",
    plannedMinutes: 120,
    cityId: "balneario-camboriu",
    district: "Barra Sul",
    place: "Rua 4500, 77",
    clientFirstName: "Aline",
    accessStatus: "house",
    title: t('Кронштейн для ТВ 65"', 'Suporte para TV 65"'),
    amountCents: 55_000,
    status: "scheduled",
    brief: {
      service: t('наклонный кронштейн для ТВ 65"', 'suporte inclinável para TV 65"'),
      surface: t("стена из ГКЛ с усилением", "parede de drywall com reforço"),
      anchors: t("откидные дюбели 8 мм", "buchas basculantes 8 mm"),
    },
    checklistDone: [],
    photos: { before: 0, after: 0 },
    consumables: [],
    review: "not_yet",
  },
];
