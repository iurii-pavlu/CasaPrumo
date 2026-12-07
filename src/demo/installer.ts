import type { InstallerJob, InstallerProfile } from "./types";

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
