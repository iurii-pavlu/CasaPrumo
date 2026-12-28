/** Why the owner may open the closed archive of an erased client (C-30c). The database has the same list. */
export const ARCHIVE_REASONS = ["claim", "payment", "authority", "client_request"] as const;
export type ArchiveReason = (typeof ARCHIVE_REASONS)[number];

/** One archive in Settings → «Архив клиентов». No personal data. */
export interface ArchiveListItem {
  clientId: string;
  /** ISO times. */
  erasedAt: string;
  keepUntil: string;
  destroyedAt: string | null;
  /** Null when nobody counted them after a restore. */
  messages: number | null;
  /** Null while they are being moved. */
  photos: number | null;
  /** The orders it is found by, as they stay in the books. */
  orders: { label: string; createdAt: string; amountCents: number | null; citySlug: string }[];
  openings: { at: string; by: string; reason: ArchiveReason }[];
}

/** What the owner sees of an opened archive. The photos come one by one, by their place in the list. */
export interface OpenedArchive {
  openingId: string;
  name: string;
  phone: string | null;
  messages: { orderLabel: string | null; text: string; at: string; sent: boolean }[];
  photos: { orderLabel: string; kind: "before" | "after" | "measurement"; at: string }[];
}

/** The archives with an order whose number holds what was typed («142», «#0142»); all for nothing typed. */
export function findArchives(archives: readonly ArchiveListItem[], typed: string): ArchiveListItem[] {
  const digits = typed.replace(/\D/g, "").replace(/^0+/, "");
  if (digits === "") return typed.trim() === "" ? [...archives] : [];
  return archives.filter((a) => a.orders.some((o) => o.label.replace(/\D/g, "").includes(digits)));
}
