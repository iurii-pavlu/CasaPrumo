/**
 * The client's answer about the photos of an order in marketing (C-03,
 * docs/BACKEND.md §10), shared by the server, the installer's phone and the
 * order drawer. Two answers (the owner's decision of 27/12/2026): «нет», which
 * also holds while nobody asked, and «да, без имени и адреса». A post with the
 * client's name needs a separate yes, which comes with Social (D5).
 */
export const photoConsentAnswers = ["no", "anonymous"] as const;
export type PhotoConsentAnswer = (typeof photoConsentAnswers)[number];

/** How the client answered; `on_site` is recorded only by the installer's phone. */
export const photoConsentVias = ["on_site", "whatsapp", "phone", "in_person"] as const;
export type PhotoConsentVia = (typeof photoConsentVias)[number];

/** What the owner and a manager choose from in the order. */
export const officeConsentVias = ["whatsapp", "phone", "in_person"] as const;
export type OfficeConsentVia = (typeof officeConsentVias)[number];

/** A recorded answer, as the order drawer shows it. */
export interface PhotoConsent {
  answer: PhotoConsentAnswer;
  via: PhotoConsentVia;
  /** São Paulo day of the answer, "2026-12-27". */
  answeredOn: string;
  /** Who recorded it. */
  recordedBy: string;
}

/**
 * The client said «no» to the office (the owner or a manager recorded it). The
 * installer's phone shows it and cannot change it; only the office can.
 */
export function declinedInOffice(consent: Pick<PhotoConsent, "answer" | "via"> | null | undefined): boolean {
  return consent?.answer === "no" && consent.via !== "on_site";
}

/** The answer in force: no record counts as «no». */
export function consentAnswer(consent: Pick<PhotoConsent, "answer"> | null | undefined): PhotoConsentAnswer {
  return consent?.answer ?? "no";
}
