/**
 * What «Удалить по запросу» shows and checks (LGPD, C-30), shared by the
 * dialog and the server (`src/server/clients/erase.ts`). docs/LGPD.md lists
 * every place and what happens to it.
 */

/** What the server found about a client before an erasure. Order numbers as «#0142». */
export interface ErasurePreview {
  /** The client's name, to be typed as the confirmation. */
  name: string;
  /** Kept without the person: the numbers stay for the books. */
  orders: string[];
  /** What disappears from the panel: counts only. Photos and messages go into the closed archive. */
  counts: { quotes: number; photos: number; measurements: number; messages: number; cases: number };
  /** ISO time until which the photos and messages stay in the archive; null when there are none. */
  archiveUntil: string | null;
  /** Orders not closed yet: close them first. Nothing is erased while any is here. */
  openOrders: string[];
  /** Orders with a case (complaint, warranty) not resolved yet: the same. */
  openCases: string[];
  /** Closed orders whose money does not match: the owner says it is settled. */
  moneyOrders: string[];
}

const normal = (text: string) => text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/** Whether what was typed is the client's name (case and extra spaces do not matter). */
export function nameConfirmed(name: string, typed: string): boolean {
  return normal(typed) !== "" && normal(typed) === normal(name);
}
