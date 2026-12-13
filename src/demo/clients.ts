/**
 * Client details behind Orders → Клиенты (A-20, S-05): mailing consent,
 * birthday, tags and the service kind of each order, used by the segments
 * builder. Columns follow docs/BACKEND.md §2 `clients` (marketing_consent,
 * consent_at, consent_source, birth_date, tags[]). Invented, LGPD-safe: only
 * day and month of a birthday are kept.
 */
import type { Client } from "./types";

export const clientTags = ["review5", "referrer", "newBuild", "complaint", "partner"] as const;
export type ClientTag = (typeof clientTags)[number];

export const serviceKinds = ["curtains", "blinds", "tv", "furniture"] as const;
export type ServiceKind = (typeof serviceKinds)[number];

/** How the client agreed to mailings (`clients.consent_source`). */
export type ConsentSource = "whatsapp" | "leadForm" | "afterJob";

export interface ClientRecord {
  /** ISO date of the mailing consent; null = no consent (LGPD default). */
  consentSince: string | null;
  consentSource?: ConsentSource;
  /** Birthday as "MM-DD", for birthday segments; no year. */
  birthday?: string;
  tags: readonly ClientTag[];
}

export const clientRecords: Readonly<Record<string, ClientRecord>> = {
  "c-marcos": {
    consentSince: "2026-12-06",
    consentSource: "whatsapp",
    birthday: "03-22",
    tags: ["newBuild"],
  },
  "c-patricia": { consentSince: null, birthday: "12-19", tags: [] },
  "c-studio-linha": { consentSince: null, tags: ["partner"] },
  "c-ana": { consentSince: "2026-12-02", consentSource: "whatsapp", birthday: "12-14", tags: ["newBuild"] },
  "c-carlos": { consentSince: "2026-12-01", consentSource: "leadForm", birthday: "07-03", tags: [] },
  "c-helena": { consentSince: "2026-12-03", consentSource: "whatsapp", birthday: "12-28", tags: [] },
  "c-juliana": { consentSince: null, birthday: "05-11", tags: ["newBuild"] },
  "c-roberto": { consentSince: null, tags: [] },
  "c-fernanda": {
    consentSince: "2026-12-05",
    consentSource: "afterJob",
    birthday: "12-09",
    tags: ["review5", "referrer"],
  },
  "c-lucas": { consentSince: null, birthday: "09-30", tags: [] },
  "c-rafael": {
    consentSince: "2026-11-27",
    consentSource: "afterJob",
    birthday: "01-17",
    tags: ["complaint"],
  },
  "c-mariana": {
    consentSince: "2026-11-28",
    consentSource: "afterJob",
    birthday: "11-02",
    tags: ["review5"],
  },
  "c-gustavo": {
    consentSince: "2026-11-30",
    consentSource: "afterJob",
    birthday: "12-23",
    tags: ["referrer"],
  },
  "c-camila": { consentSince: "2026-12-01", consentSource: "afterJob", birthday: "06-14", tags: ["review5"] },
  "c-eduardo": {
    consentSince: "2026-12-03",
    consentSource: "afterJob",
    birthday: "08-25",
    tags: ["newBuild"],
  },
  "c-larissa": {
    consentSince: "2026-12-04",
    consentSource: "afterJob",
    birthday: "12-02",
    tags: ["review5"],
  },
  "c-vinicius": { consentSince: null, birthday: "04-08", tags: [] },
};

/** Service kinds of each order, by order number (the segment "service type"). */
export const orderServices: Readonly<Record<string, readonly ServiceKind[]>> = {
  "#0150": ["curtains"],
  "#0151": ["tv", "blinds"],
  "#0152": ["blinds"],
  "#0142": ["curtains", "tv"],
  "#0143": ["furniture"],
  "#0144": ["curtains"],
  "#0145": ["curtains"],
  "#0146": ["blinds"],
  "#0131": ["tv"],
  "#0125": ["curtains"],
  "#0126": ["blinds"],
  "#0127": ["tv"],
  "#0128": ["furniture"],
  "#0129": ["curtains"],
  "#0130": ["blinds"],
  "#0138": ["curtains"],
  "#0139": ["furniture"],
};

/**
 * Mailing consent of a client: the flag set by the new-lead form wins, then
 * the seed record. No record means no consent.
 */
export function hasMarketingConsent(client: Pick<Client, "id" | "marketingConsent">): boolean {
  return client.marketingConsent ?? (clientRecords[client.id]?.consentSince ?? null) !== null;
}
