/**
 * Pix provider layer (B-22, docs/BACKEND.md §4.4): Banco Inter adapter and
 * its mock behind one interface. Services: B-23 (charge on Finish), B-24
 * (webhook), B-25a (reconcile).
 */
export { createPixProvider, INTER_CONNECTION_VARS, readPixConfig, type PixConfig } from "./config";
export { PixError, type PixErrorCode } from "./errors";
export {
  assertTxid,
  centsToDecimal,
  decimalToCents,
  E2E_ID_PATTERN,
  isValidE2eId,
  isValidTxid,
  maskPayerName,
  MAX_CHARGE_CENTS,
  TXID_PATTERN,
} from "./format";
export { INTER_DEFAULT_BASE_URL, INTER_SCOPES, InterPixAdapter } from "./inter-adapter";
export { createMemoryPixStore, InterMockAdapter, MOCK_PIX_KEY, type MockPixStore } from "./mock-adapter";
export { createMtlsTransport, type HttpRequest, type HttpResponse, type HttpTransport } from "./transport";
export type * from "./types";
export { checkWebhookDelivery, parseWebhookBody, webhookSecretMatches } from "./webhook";
