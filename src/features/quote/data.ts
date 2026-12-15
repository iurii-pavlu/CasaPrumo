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
}
