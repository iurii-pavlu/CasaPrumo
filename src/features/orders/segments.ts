/**
 * Clients table and segments builder (S-05, docs/03_screens.md; A-20).
 * Pure functions so that Mailing (A-31) and the Phase B segment query reuse
 * the same rules. LGPD (docs/BACKEND.md §1 rule 5): a segment may hold
 * clients without consent, but only consented clients are mailing recipients.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import {
  clientTags,
  serviceKinds,
  type ClientRecord,
  type ClientTag,
  type ServiceKind,
} from "@/demo/clients";
import type { CityId, Client, LocalizedText, Order } from "@/demo/types";
import { consentAnswer, type PhotoConsent } from "@/features/photo-consent/consent";
import type { ClientPlace } from "./client-place";

export interface ClientRow {
  client: Client;
  /** Orders of any status. */
  orderCount: number;
  /** Sum of paid orders (lifetime value), cents. */
  ltvCents: number;
  /** ISO date of the latest paid order; null = never paid. */
  lastPaidAt: string | null;
  services: readonly ServiceKind[];
  source: LocalizedText | null;
  consentSince: string | null;
  /** "MM-DD" or null. */
  birthday: string | null;
  tags: readonly ClientTag[];
}

export const spendRanges = ["any", "none", "lt750", "gte750", "gte1000"] as const;
export type SpendRange = (typeof spendRanges)[number];

export interface SegmentFilters {
  city: CityFilter;
  /** "any", "none" (never paid) or a month "YYYY-MM" of the last paid order. */
  lastOrder: string;
  /** 1–12, or null for any. */
  birthMonth: number | null;
  service: ServiceKind | "any";
  spend: SpendRange;
  /** All selected tags must be present. */
  tags: readonly ClientTag[];
  consent: "any" | "yes" | "no";
}

export const emptySegment: SegmentFilters = {
  city: "all",
  lastOrder: "any",
  birthMonth: null,
  service: "any",
  spend: "any",
  tags: [],
  consent: "any",
};

export interface ClientSources {
  records: Readonly<Record<string, ClientRecord>>;
  orderServices: Readonly<Record<string, readonly ServiceKind[]>>;
  /** Consent date per client set in this session (new-lead form); wins over the record. */
  consentOverrides?: Readonly<Record<string, string | null>>;
}

/** One row per client, newest activity first is left to the table's sort. */
export function buildClientRows(
  clients: readonly Client[],
  orders: readonly Order[],
  { records, orderServices, consentOverrides = {} }: ClientSources,
): ClientRow[] {
  return clients.map((client) => {
    const own = orders.filter((o) => o.clientId === client.id);
    const paid = own.filter((o) => o.status === "paid");
    const record = records[client.id];
    const lastPaidAt = paid.reduce<string | null>(
      (last, o) => (o.paidAt && (!last || o.paidAt > last) ? o.paidAt : last),
      null,
    );
    const consentSince =
      client.id in consentOverrides
        ? (consentOverrides[client.id] ?? null)
        : client.marketingConsent === false
          ? null
          : (record?.consentSince ?? null);
    return {
      client,
      orderCount: own.length,
      ltvCents: paid.reduce((sum, o) => sum + (o.amountCents ?? 0), 0),
      lastPaidAt,
      services: serviceKinds.filter((k) => own.some((o) => orderServices[o.number]?.includes(k))),
      source: own.at(-1)?.source ?? null,
      consentSince,
      birthday: record?.birthday ?? null,
      tags: record?.tags ?? [],
    };
  });
}

function inSpend(cents: number, range: SpendRange): boolean {
  switch (range) {
    case "any":
      return true;
    case "none":
      return cents === 0;
    case "lt750":
      return cents > 0 && cents < 75_000;
    case "gte750":
      return cents >= 75_000;
    case "gte1000":
      return cents >= 100_000;
  }
}

export function matchesSegment(row: ClientRow, f: SegmentFilters): boolean {
  if (f.city !== "all" && row.client.cityId !== f.city) return false;
  if (f.lastOrder === "none" && row.lastPaidAt !== null) return false;
  if (f.lastOrder !== "any" && f.lastOrder !== "none" && row.lastPaidAt?.slice(0, 7) !== f.lastOrder)
    return false;
  if (f.birthMonth !== null && Number(row.birthday?.slice(0, 2)) !== f.birthMonth) return false;
  if (f.service !== "any" && !row.services.includes(f.service)) return false;
  if (!inSpend(row.ltvCents, f.spend)) return false;
  if (f.tags.some((tag) => !row.tags.includes(tag))) return false;
  if (f.consent === "yes" && row.consentSince === null) return false;
  if (f.consent === "no" && row.consentSince !== null) return false;
  return true;
}

export interface SegmentSummary {
  total: number;
  /** Mailing recipients: consented clients only. */
  recipients: number;
  withoutConsent: number;
}

export function segmentSummary(rows: readonly ClientRow[]): SegmentSummary {
  const recipients = rows.filter((r) => r.consentSince !== null).length;
  return { total: rows.length, recipients, withoutConsent: rows.length - recipients };
}

/** Clients a WhatsApp mailing may go to (A-31 reuses this): consented only. */
export function mailingRecipients(rows: readonly ClientRow[]): ClientRow[] {
  return rows.filter((r) => r.consentSince !== null);
}

/** Months of last paid orders, newest first, for the "last order" filter. */
export function lastOrderMonths(rows: readonly ClientRow[]): string[] {
  const months = new Set(rows.flatMap((r) => (r.lastPaidAt ? [r.lastPaidAt.slice(0, 7)] : [])));
  return [...months].sort().reverse();
}

/** How many filters differ from the empty segment (the mobile "Фильтры · N" button). */
export function activeFilterCount(f: SegmentFilters): number {
  return (
    (f.city !== "all" ? 1 : 0) +
    (f.lastOrder !== "any" ? 1 : 0) +
    (f.birthMonth !== null ? 1 : 0) +
    (f.service !== "any" ? 1 : 0) +
    (f.spend !== "any" ? 1 : 0) +
    f.tags.length +
    (f.consent !== "any" ? 1 : 0)
  );
}

const cityIds: readonly CityId[] = ["blumenau", "balneario-camboriu", "itajai", "itapema", "florianopolis"];

/** Segment as URL parameters, for the hand-over to Mailing (`/mailing?…`). */
export function segmentToParams(f: SegmentFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.city !== "all") p.set("city", f.city);
  if (f.lastOrder !== "any") p.set("lastOrder", f.lastOrder);
  if (f.birthMonth !== null) p.set("birthMonth", String(f.birthMonth));
  if (f.service !== "any") p.set("service", f.service);
  if (f.spend !== "any") p.set("spend", f.spend);
  if (f.tags.length) p.set("tags", f.tags.join(","));
  // Mailing never takes clients without consent, whatever the filter said.
  p.set("consent", "yes");
  return p;
}

/** Reads a segment back from URL parameters; unknown values fall back to "any". */
export function segmentFromParams(p: URLSearchParams): SegmentFilters {
  const city = p.get("city");
  const lastOrder = p.get("lastOrder");
  const month = Number(p.get("birthMonth"));
  const service = p.get("service");
  const spend = p.get("spend");
  const consent = p.get("consent");
  return {
    city: cityIds.includes(city as CityId) ? (city as CityId) : "all",
    lastOrder: lastOrder === "none" || /^\d{4}-\d{2}$/.test(lastOrder ?? "") ? (lastOrder as string) : "any",
    birthMonth: Number.isInteger(month) && month >= 1 && month <= 12 ? month : null,
    service: (serviceKinds as readonly string[]).includes(service ?? "") ? (service as ServiceKind) : "any",
    spend: (spendRanges as readonly string[]).includes(spend ?? "") ? (spend as SpendRange) : "any",
    tags: (p.get("tags") ?? "")
      .split(",")
      .filter((tag): tag is ClientTag => (clientTags as readonly string[]).includes(tag)),
    consent: consent === "yes" || consent === "no" ? consent : "any",
  };
}

/** The order the client drawer opens on: the newest open order, else the newest one. */
export function drawerOrderFor<T extends Order>(clientId: string, orders: readonly T[]): T | undefined {
  const own = orders.filter((o) => o.clientId === clientId);
  return own.find((o) => o.status !== "paid" && o.status !== "lost") ?? own[0];
}

const photoConsentOf = (consent: PhotoConsent | undefined) => ({
  given: consentAnswer(consent) === "anonymous",
  answeredOn: consent?.answeredOn ?? null,
  via: consent?.via ?? null,
});

/** LGPD data export of one client (Phase A: the demo record as JSON). */
export function clientExport(
  row: ClientRow,
  orders: readonly Order[],
  extra: {
    address?: string;
    /** The building's access and the point on the map (MAP-1). */
    place?: Pick<ClientPlace, "accessStatus" | "point">;
    exportedAt: string;
    demo?: boolean;
    /** The answers about job photos by order number (C-03). */
    photoConsents?: Readonly<Record<string, PhotoConsent>>;
  },
): string {
  const { client } = row;
  return JSON.stringify(
    {
      exportedAt: extra.exportedAt,
      note: extra.demo === false ? "Casa Prumo · LGPD art. 18" : "Casa Prumo · LGPD art. 18 · demo data",
      client: {
        name: client.firstName,
        phone: client.phoneMasked,
        city: client.cityId,
        district: client.district ?? null,
        address: extra.address ?? null,
        buildingAccess: extra.place?.accessStatus ?? null,
        mapPoint: extra.place?.point ?? null,
        channel: client.channel,
        birthday: row.birthday,
        tags: row.tags,
      },
      marketingConsent: { given: row.consentSince !== null, since: row.consentSince },
      orders: orders
        .filter((o) => o.clientId === client.id)
        .map((o) => ({
          number: o.number,
          status: o.status,
          job: o.title["pt-BR"],
          amountCents: o.amountCents,
          paidAt: o.paidAt ?? null,
          // May the photos of this job be shown, without name and address (C-03).
          photoConsent: photoConsentOf(extra.photoConsents?.[o.number]),
        })),
    },
    null,
    2,
  );
}
