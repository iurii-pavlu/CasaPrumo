/**
 * Portfolio of the prototype (S-16, C-03): paid demo orders whose invented
 * client agreed to show the photos, and the recorded answers the order drawer
 * shows. The photos are placeholders (LGPD: no real home is shown).
 */
import type { PhotoConsent } from "@/features/photo-consent/consent";
import type { PortfolioData, PortfolioWork } from "@/features/portfolio/data";
import { orders } from "./orders";

const installer = "Mestre 1";

export const demoPhotoConsents: Readonly<Record<string, PhotoConsent>> = {
  "#0131": { answer: "anonymous", via: "on_site", answeredOn: "2026-12-05", recordedBy: installer },
  "#0126": { answer: "anonymous", via: "whatsapp", answeredOn: "2026-11-29", recordedBy: "Iurii" },
  "#0125": { answer: "anonymous", via: "on_site", answeredOn: "2026-11-27", recordedBy: installer },
  "#0127": { answer: "no", via: "on_site", answeredOn: "2026-11-30", recordedBy: installer },
};

const work = (number: string, photos: number, hasBefore: boolean): PortfolioWork => {
  const order = orders.find((o) => o.number === number)!;
  return {
    orderNumber: order.number,
    cityId: order.cityId,
    title: order.title,
    finishedOn: order.paidAt!,
    photos: Array.from({ length: photos }, (_, i) => ({ fileId: `${number}-${i + 1}`, jobId: number })),
    hasBefore,
  };
};

export const demoPortfolio: PortfolioData = {
  works: [work("#0131", 3, true), work("#0126", 2, true), work("#0125", 2, false)],
  withoutConsent: 4,
  onServer: false,
};
