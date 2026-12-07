import type { InstallerAgendaJob, InstallerJob, InstallerProfile, InstallerStockItem } from "./types";

/**
 * Installer "Hoje" (docs/mockups/Workshop.dc.html): three jobs in BC today.
 * ASSUMPTION: these orders are not on the Orders board yet (the mockups show
 * different snapshots); A-12 may link them to pipeline orders.
 */
export const installerProfile: InstallerProfile = {
  personId: "installer-1",
  grade: "pleno",
  monthlyTarget: { done: 11, target: 30 },
  assistantQuota: { used: 8, limit: 20 },
  payout: { accruedCents: 242_000, nextPayoutDate: "2027-01-05" },
  skills: [
    { id: "curtains", confirmed: true },
    { id: "blinds", confirmed: true },
    { id: "tvMount", confirmed: true },
    { id: "shelves", confirmed: true },
    { id: "drywall", confirmed: false },
  ],
  month: { minutesWorked: 1_600, fiveStarReviews: 4, onTimeJobs: 10 },
};

export const installerJobsToday: readonly InstallerJob[] = [
  {
    id: "job-1",
    orderNumber: "#0147",
    scheduledTime: "09:00",
    clientFirstName: "Beatriz",
    place: "Ed. Mar Azul, apto 1204",
    district: "Centro",
    cityId: "balneario-camboriu",
    accessStatus: "cleared",
    summary: "2 trilhos no cortineiro · Centro",
    details: {
      service: "2 trilhos no cortineiro, 3,2 m cada",
      surface: "forro de gesso com cortineiro",
      anchors: "buchas Fischer Duopower 6 mm",
    },
    checklist: ["vacuum", "floorProtection", "photos"],
    amountCents: 98_000,
  },
  {
    id: "job-2",
    orderNumber: "#0148",
    scheduledTime: "14:00",
    clientFirstName: "Cláudia",
    place: "Res. Jardim Atlântico, apto 702",
    district: "Pioneiros",
    cityId: "balneario-camboriu",
    accessStatus: "pending",
    summary: "Persianas, 3 janelas · Pioneiros",
    details: {
      service: "3 persianas rolô no vão da janela",
      surface: "concreto aparente",
      anchors: "buchas S6 e parafusos 4,2 × 40",
    },
    checklist: ["vacuum", "floorProtection", "photos"],
    amountCents: 84_000,
  },
  {
    id: "job-3",
    orderNumber: "#0149",
    scheduledTime: "16:30",
    clientFirstName: "Thiago",
    place: "Rua das Gaivotas, 318",
    district: "Ariribá",
    cityId: "balneario-camboriu",
    accessStatus: "house",
    summary: 'TV 55" na parede · Ariribá',
    details: {
      service: 'suporte fixo para TV 55" e passagem de cabos',
      surface: "parede de drywall com reforço",
      anchors: "buchas basculantes 8 mm",
    },
    checklist: ["vacuum", "floorProtection", "photos"],
    amountCents: 45_000,
  },
];

/**
 * Next 7 days after today (Tue 08/12 – Mon 14/12). Tomorrow matches the
 * assistant's "График на завтра" answer.
 */
export const installerAgenda: readonly InstallerAgendaJob[] = [
  {
    id: "ag-1",
    date: "2026-12-08",
    time: "09:30",
    district: "Centro",
    cityId: "balneario-camboriu",
    accessStatus: "cleared",
    summary: "Trilho no cortineiro, sala",
  },
  {
    id: "ag-2",
    date: "2026-12-08",
    time: "15:00",
    district: "Pioneiros",
    cityId: "balneario-camboriu",
    accessStatus: "cleared",
    summary: "Persianas, 2 janelas",
  },
  {
    id: "ag-3",
    date: "2026-12-09",
    time: "10:00",
    district: "Victor Konder",
    cityId: "blumenau",
    accessStatus: "pending",
    summary: "Varão de cortina, 2 quartos",
  },
  {
    id: "ag-4",
    date: "2026-12-11",
    time: "08:30",
    district: "Barra Sul",
    cityId: "balneario-camboriu",
    accessStatus: "house",
    summary: 'Suporte para TV 65"',
  },
  {
    id: "ag-5",
    date: "2026-12-12",
    time: "09:00",
    district: "Nações",
    cityId: "balneario-camboriu",
    accessStatus: "pending",
    summary: "Prateleiras e nichos",
  },
];

/** Materials and tools issued to the installer. Low items: screws and toggle anchors. */
export const installerStock: readonly InstallerStockItem[] = [
  {
    id: "anchor-s6",
    kind: "material",
    name: { ru: "Дюбели S6", "pt-BR": "Buchas S6" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 120,
    lowAt: 50,
  },
  {
    id: "screw-42x40",
    kind: "material",
    name: { ru: "Саморезы 4,2 × 40", "pt-BR": "Parafusos 4,2 × 40" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 35,
    lowAt: 50,
  },
  {
    id: "anchor-duopower-6",
    kind: "material",
    name: { ru: "Дюбели Fischer Duopower 6 мм", "pt-BR": "Buchas Fischer Duopower 6 mm" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 40,
    lowAt: 30,
  },
  {
    id: "anchor-toggle-8",
    kind: "material",
    name: { ru: "Откидные дюбели 8 мм", "pt-BR": "Buchas basculantes 8 mm" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 6,
    lowAt: 10,
  },
  {
    id: "shoe-covers",
    kind: "material",
    name: { ru: "Бахилы", "pt-BR": "Propés" },
    unit: { ru: "пар", "pt-BR": "pares" },
    qty: 18,
    lowAt: 10,
  },
  {
    id: "drill",
    kind: "tool",
    name: { ru: "Перфоратор Bosch", "pt-BR": "Furadeira Bosch" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 1,
  },
  {
    id: "vacuum",
    kind: "tool",
    name: { ru: "Пылесос", "pt-BR": "Aspirador" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 1,
  },
  {
    id: "laser-level",
    kind: "tool",
    name: { ru: "Лазерный уровень", "pt-BR": "Nível a laser" },
    unit: { ru: "шт.", "pt-BR": "un." },
    qty: 1,
  },
];
