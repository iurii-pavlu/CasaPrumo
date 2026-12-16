/**
 * What the quote screen and its PDF preview read for one order (B-06a),
 * loaded on the server from a repository (`src/server/repositories`). The
 * week's price step lives on the device until B-15, so the context is built
 * from this on the client (`getQuoteContext` in model.ts).
 */
import type { QuoteSeed, QuoteTravel } from "@/demo/quotes";
import type { Client, Order } from "@/demo/types";

export interface QuoteSource {
  /** Route id: the order number without "#", e.g. "0151". */
  id: string;
  order: Order;
  client: Client;
  /** The saved draft of the order, if any. */
  saved: QuoteSeed | null;
  /** Next route day and travel cost of the order's city; null when the city has none. */
  travel: Omit<QuoteTravel, "cityId"> | null;
  /**
   * Set when the draft is kept in the database (B-17a); absent in the demo,
   * where the draft stays on the device. `draft` describes the saved draft,
   * `sent` the newest quote when it was sent (then `saved` shows it).
   */
  server?: { draft: ServerDraftState | null; sent: ServerSentState | null };
}

/** The order's newest quote when it was sent (B-17b): the screen shows it and its chat. */
export interface ServerSentState {
  /** ISO instants. */
  sentAt: string;
  validUntil: string;
  totalCents: number;
  /** The wa.me chat prepared when it was sent; null if the log has none. */
  waLink: string | null;
}

export interface ServerDraftState {
  /** The client message as the owner edited it; null uses the text made from the items. */
  message: string | null;
  followUp: boolean;
  /** The draft's price step is no longer in force: the screen moves it to the week's step. */
  stepEnded: boolean;
}
