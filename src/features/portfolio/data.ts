/**
 * What Marketing → «Портфолио» reads (S-16, C-03): finished works whose client
 * agreed to show the photos, after-photos only. No client name, district or
 * address is here: the consent is «без имени и адреса».
 */
import type { CityId, LocalizedText } from "@/demo/types";

export interface PortfolioPhoto {
  fileId: string;
  jobId: string;
}

export interface PortfolioWork {
  orderNumber: string;
  cityId: CityId;
  /** The job as the owner named it; shown inside the panel only. */
  title: LocalizedText;
  /** São Paulo day the (last) visit was finished, "2026-12-27". */
  finishedOn: string;
  /** After-photos, oldest first. */
  photos: readonly PortfolioPhoto[];
  /** The work has photos from before too: only such a work counts for KR P1.2 (docs/OKR.md). */
  hasBefore: boolean;
}

export interface PortfolioData {
  /** Newest first. */
  works: readonly PortfolioWork[];
  /** Finished orders with after-photos whose client was not asked or said «no». */
  withoutConsent: number;
  /** False in the demo: its photos are placeholders and nothing is downloaded. */
  onServer: boolean;
}

/** Works with photos before and after, the count of KR P1.2 «Работы в портфолио с фото до и после». */
export function worksForKr(works: readonly PortfolioWork[]): number {
  return works.filter((w) => w.hasBefore && w.photos.length > 0).length;
}

/**
 * The name of a downloaded photo, e.g. `casa-prumo-obra-0145-2.jpg`: the order's
 * number, which means something only inside the panel, and never a name or a place.
 */
export function portfolioFileName(orderNumber: string, index: number): string {
  return `casa-prumo-obra-${orderNumber.replace(/\D/g, "")}-${index}.jpg`;
}
