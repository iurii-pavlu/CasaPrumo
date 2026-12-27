/**
 * What the quote screen and its PDF preview read for one order (B-06a),
 * loaded on the server from a repository (`src/server/repositories`). The
 * week's price step lives on the device until B-15, so the context is built
 * from this on the client (`getQuoteContext` in model.ts).
 */
import type { QuoteSeed, QuoteTravel } from "@/demo/quotes";
import type { Client, Order } from "@/demo/types";
import type { MarginContext } from "@/lib/margin-engine";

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
  /**
   * What the order's margin is made of, from the database (B-19): pay models,
   * stock used, travel cost and `margin.rules`. Sent only to the owner
   * (`canSeeMargin`); null for anyone else, so no other role's page carries
   * it. Absent in the demo, where the margin uses the demo settings.
   */
  margin?: MarginContext | null;
  /**
   * The owner's margin could not be read (a setting or pay model that does not
   * parse, B-19b): the screen says so instead of failing; `margin` is null.
   */
  marginUnavailable?: boolean;
}

/** The order's newest quote when it was sent (B-17b): the screen shows it and its chat. */
export interface ServerSentState {
  /** Named back to the server when its chat is opened again. */
  quoteId: string;
  /** ISO instants. */
  sentAt: string;
  validUntil: string;
  totalCents: number;
  /** Its chat can be opened again; the server builds the link then, for the client's phone of that moment. */
  hasChat: boolean;
}

export interface ServerDraftState {
  /** The client message as the owner edited it; null uses the text made from the items. */
  message: string | null;
  followUp: boolean;
  /** The draft's price step is no longer in force: the screen moves it to the week's step. */
  stepEnded: boolean;
}
