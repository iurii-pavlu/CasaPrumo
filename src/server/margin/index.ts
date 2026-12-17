/**
 * Margin engine on the server (B-19, docs/BACKEND.md §4.5). The money is
 * computed by the shared engine in `src/lib/margin-engine.ts`; only the owner
 * ever sees a margin (`canSeeMargin`).
 */
export { MarginError, type MarginErrorCode } from "./errors";
export { defaultMarginRules, loadMarginRules, MARGIN_RULES_KEY, marginRulesValue } from "./rules";
export {
  loadOrderMarginContext,
  orderMargin,
  payModelTerms,
  type OrderMargin,
  type OrderMarginContext,
} from "./inputs";
export {
  openPeriodStart,
  recomputeOpenMargins,
  snapshotOnClose,
  snapshotOrderMargin,
  type RecomputeResult,
  type SnapshotOutcome,
  type SnapshotReason,
} from "./snapshot";
