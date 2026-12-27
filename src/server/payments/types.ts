/**
 * Pix provider contract (B-22, docs/BACKEND.md §4.4). The Pix services (B-23
 * charge on Finish, B-24 webhook, B-25a reconcile) talk to the bank only
 * through this interface. Two implementations: `InterPixAdapter` (Banco Inter
 * API Pix, mTLS) and `InterMockAdapter` (in memory, used whenever the INTER_*
 * variables are empty). Both pass the same contract tests.
 *
 * Money is integer centavos everywhere (invariant 1); the bank's decimal
 * strings ("110.00") are converted at the edge, in `format.ts`.
 */

/** Which implementation answered: stored in `pix_charges.provider`. */
export type PixProviderName = "inter" | "mock";

/**
 * State of an immediate charge (`cob`), in the words of `pix_charge_status`.
 * BCB status → ours: ATIVA → active, CONCLUIDA → paid,
 * REMOVIDA_PELO_USUARIO_RECEBEDOR → cancelled, REMOVIDA_PELO_PSP → expired.
 */
export type PixChargeState = "active" | "paid" | "expired" | "cancelled";

/** Who pays, when we know: shown in the payer's bank app. Optional in the BCB API. */
export interface PixDebtor {
  name: string;
  /** 11 digits (CPF) or 14 digits (CNPJ), digits only. */
  document: string;
}

export interface CreatePixChargeInput {
  /** `[a-zA-Z0-9]{26,35}` (invariant 3); B-23 derives it from the order. */
  txid: string;
  /** Integer centavos, > 0. */
  amountCents: number;
  /** Seconds the QR code stays payable, counted from creation at the bank. */
  expiresInSeconds: number;
  /** Text shown to the payer, at most 140 characters (BCB `solicitacaoPagador`). */
  payerMessage?: string;
  debtor?: PixDebtor;
}

/** A charge as the bank reports it. */
export interface PixCharge {
  provider: PixProviderName;
  txid: string;
  state: PixChargeState;
  amountCents: number;
  /** "Pix Copia e Cola" text; the QR code on the installer's phone encodes it. */
  qrPayload: string;
  createdAt: Date;
  expiresAt: Date;
  /** Bank revision of the charge; a repeated create with the same body keeps it. */
  revision: number;
}

/** One Pix received in the account, from a webhook or from the bank's API. */
export interface ReceivedPix {
  /** EndToEndId: idempotency key of the payment (invariant 4). */
  e2eId: string;
  /** The charge it pays; null for a Pix sent straight to the key (unmatched inbox). */
  txid: string | null;
  amountCents: number;
  paidAt: Date;
  /** The Pix key that received it, when the bank sent one (nothing in the panel uses it). */
  pixKey: string | null;
  /** Free text the payer typed, if any; not trusted, never used for matching. */
  payerInfo: string | null;
  /** Payer's name with only the first name and initials kept ("Joana S."), or null. */
  payerNameMasked: string | null;
  /**
   * Refunds (BCB `devolucoes`) the bank reports for this Pix; empty for a new
   * payment. The bank notifies a refund with the original EndToEndId, so
   * B-24 must not take a known `e2e_id` with refunds as a mere repeat.
   */
  refunds: PixRefund[];
}

export interface PixRefund {
  /** Our refund id (BCB `id`). */
  id: string;
  amountCents: number;
  /** BCB status as sent: EM_PROCESSAMENTO, DEVOLVIDO, NAO_REALIZADO. */
  status: string;
  /**
   * When the money went back (BCB `horario.liquidacao`, else `horario.solicitacao`), when the
   * bank sent a readable time; the booking of a `DEVOLVIDO` refund (S1d) falls back to the moment
   * it reads the record.
   */
  refundedAt?: Date;
}

/** What a webhook delivery carried, after its shared secret and body were checked. */
export interface PixWebhookBatch {
  /** One entry per EndToEndId; a repeat inside one delivery is dropped here. */
  payments: ReceivedPix[];
  /** How many repeats inside this delivery were dropped. */
  duplicatesDropped: number;
  /** Entries left out because they cannot be read (S3); the readable ones are still booked. */
  unreadable?: UnreadablePix[];
}

/**
 * A record the bank sent that the panel cannot read (B-47 S3): no EndToEndId,
 * amount or time in the expected format, or a refund it cannot read. It is
 * left out, counted and journalled, and the rest of the delivery or list is
 * booked, so one odd record never stops the others.
 */
export interface UnreadablePix {
  /**
   * Its EndToEndId when that much is readable, otherwise `raw:` and the first
   * 16 hex digits of the record's SHA-256, so the same record is recognised
   * run after run without keeping what it says.
   */
  ref: string;
  /** Position in the delivery or page, from 0. */
  index: number;
}

export interface PixWebhookDelivery {
  /** The raw request body, as received (not yet parsed). */
  body: string;
  /** The secret the request carried (path segment of the registered URL), or null. */
  providedSecret: string | null;
  /**
   * The reverse proxy verified Banco Inter's client certificate (mTLS,
   * BACKEND §6). Required by the real adapter; the mock ignores it, as no
   * bank calls it. B-24 sets it from the proxy, B-25b configures the proxy.
   */
  clientCertVerified: boolean;
}

/** One page of received Pix in a time window (BCB `GET /pix`), oldest first. */
export interface ReceivedPixPage {
  payments: ReceivedPix[];
  /** Page asked for, from 0. */
  page: number;
  /** Pages in the window; ask again with `page + 1` while it is smaller. */
  pageCount: number;
  /** Records on this page left out because they cannot be read (S3); absent means none. */
  unreadable?: UnreadablePix[];
}

export interface PixProvider {
  readonly name: PixProviderName;
  /**
   * Creates the immediate charge `txid` (BCB `PUT /cob/{txid}`). Idempotent:
   * the same txid with the same amount returns the existing charge, in
   * whatever state it is now; the same txid with another amount is refused
   * (`TXID_CONFLICT`). So the caller (B-23) checks `state`: after an expired
   * or cancelled charge, a new charge needs a new txid (order + attempt).
   */
  createCharge(input: CreatePixChargeInput): Promise<PixCharge>;
  /** The charge as the bank has it now; `CHARGE_NOT_FOUND` if it never existed. */
  getCharge(txid: string): Promise<PixCharge>;
  /**
   * Withdraws an active charge so it can no longer be paid (BCB
   * `PATCH /cob/{txid}` with status `REMOVIDA_PELO_USUARIO_RECEBEDOR`; B-27c,
   * when the order was paid another way). Returns the charge as the bank has
   * it afterwards: `cancelled`, or `paid` / `expired` when it was no longer
   * active, which the caller must check (a payer may have paid it a moment
   * before). `CHARGE_NOT_FOUND` if it never existed.
   */
  cancelCharge(txid: string): Promise<PixCharge>;
  /**
   * A received Pix by its EndToEndId (BCB `GET /pix/{e2eid}`), or null when the
   * bank does not know it. B-24 confirms each webhook entry with this call
   * before booking money, so a forged webhook cannot mark an order paid.
   * The Pix key is not checked here (the account may have several keys).
   */
  getReceivedPix(e2eId: string): Promise<ReceivedPix | null>;
  /**
   * Pix received in `[from, to]` (BCB `GET /pix`), one page at a time: the
   * reconcile job (B-25a) finds webhooks that never arrived. At most 7 days
   * per window.
   */
  listReceivedPix(from: Date, to: Date, page?: number): Promise<ReceivedPixPage>;
  /**
   * Checks the delivery's shared secret (and, on the real adapter, that the
   * proxy verified the bank's client certificate), then parses the body (BCB webhook
   * format `{ "pix": [...] }`). Throws `WEBHOOK_UNAUTHORIZED` or
   * `WEBHOOK_INVALID`; never touches the network or the database.
   */
  parseWebhook(delivery: PixWebhookDelivery): PixWebhookBatch;
}
