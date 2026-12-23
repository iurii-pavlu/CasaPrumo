/**
 * Quote engine on the server (B-15, docs/BACKEND.md §4.2). The money is
 * computed by the shared engine in `src/lib/quote-engine.ts`.
 */
export { QuoteError, type QuoteErrorCode } from "./errors";
export {
  defaultQuoteSettings,
  loadQuoteSettings,
  loadTravelFeeCents,
  QUOTE_RULES_KEY,
  TRAVEL_KEY,
  WASHING_KEY,
  type QuoteSettings,
  type TravelByCity,
} from "./rules";
export {
  assertDraftCurrent,
  priceQuote,
  saveOrderQuoteDraft,
  saveOrderQuoteDraftAudited,
  saveQuoteDraft,
  serviceIdsByCode,
  type OrderDraftInput,
  type PricedQuote,
  type QuoteInput,
  type QuoteLineView,
  type QuoteUpsellView,
  type SavedQuote,
} from "./service";
export type { QuoteAuditEvent, QuoteAuditRecorder, QuoteDb } from "./types";
