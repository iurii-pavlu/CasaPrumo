/**
 * Banco Inter mock (B-22): used whenever the INTER_* variables are empty
 * (owner, 15/12/2026: stubs until the company has a Banco Inter PJ account).
 * Behaves like the bank for the contract tests: idempotent create by txid,
 * BCB states, the same webhook format and the same shared-secret check, so
 * a forged webhook is refused on the mock too.
 *
 * Nothing it makes can be paid: the QR payload is `MOCK.PIX/...`, not a BR
 * Code, so a real bank app rejects it. Payments happen only through
 * `simulatePayment`, which local runs and tests call; there is no route to it.
 *
 * State lives in a `MockPixStore`, in memory by default, so one per process:
 * a payment simulated in the app is unknown to the worker's mock. When the
 * mocked end-to-end flow (BACKEND §13) runs the webhook in a job (B-24), it
 * needs a store shared by both processes (e.g. in PostgreSQL), passed here.
 */
import { randomBytes } from "node:crypto";
import { PixError } from "./errors";
import {
  assertChargeInput,
  assertE2eId,
  assertListWindow,
  assertTxid,
  centsToDecimal,
  maskPayerName,
} from "./format";
import { LIST_PAGE_SIZE } from "./inter-adapter";
import type {
  CreatePixChargeInput,
  PixCharge,
  PixProvider,
  PixRefund,
  PixWebhookBatch,
  PixWebhookDelivery,
  ReceivedPix,
  ReceivedPixPage,
} from "./types";
import { checkWebhookDelivery } from "./webhook";

/** The mock's own "Pix key"; charges and received Pix carry it. */
export const MOCK_PIX_KEY = "mock-pix-key@casaprumo.invalid";
/** ISPB used in mock EndToEndIds: all zeros, no real bank has it. */
const MOCK_ISPB = "00000000";

export interface MockPixStore {
  getCharge(txid: string): PixCharge | undefined;
  putCharge(charge: PixCharge): void;
  getPix(e2eId: string): ReceivedPix | undefined;
  putPix(pix: ReceivedPix): void;
  listPix(): ReceivedPix[];
}

export function createMemoryPixStore(): MockPixStore {
  const charges = new Map<string, PixCharge>();
  const pix = new Map<string, ReceivedPix>();
  return {
    getCharge: (txid) => charges.get(txid),
    putCharge: (charge) => void charges.set(charge.txid, charge),
    getPix: (e2eId) => pix.get(e2eId),
    putPix: (p) => void pix.set(p.e2eId, p),
    listPix: () => [...pix.values()],
  };
}

export interface MockAdapterOptions {
  /** INTER_WEBHOOK_SECRET; empty refuses every webhook, as on the real adapter. */
  webhookSecret: string;
  store?: MockPixStore;
  now?: () => Date;
}

export interface SimulatedPayment {
  /** The charge to pay; omit for a Pix sent straight to the key (no txid). */
  txid?: string;
  /** Defaults to the charge's amount; less makes a partial payment. */
  amountCents?: number;
  payerName?: string;
  payerInfo?: string;
}

const copy = (charge: PixCharge): PixCharge => ({
  ...charge,
  createdAt: new Date(charge.createdAt),
  expiresAt: new Date(charge.expiresAt),
});

/** A refund as the bank answers it; a file store gives its time back as text. */
const copyRefund = (refund: PixRefund): PixRefund => ({
  ...refund,
  ...(refund.refundedAt && { refundedAt: new Date(refund.refundedAt) }),
});

export class InterMockAdapter implements PixProvider {
  readonly name = "mock" as const;
  private readonly webhookSecret: string;
  private readonly store: MockPixStore;
  private readonly now: () => Date;

  constructor(options: MockAdapterOptions) {
    this.webhookSecret = options.webhookSecret;
    this.store = options.store ?? createMemoryPixStore();
    this.now = options.now ?? (() => new Date());
  }

  async createCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    assertChargeInput(input);
    const existing = this.store.getCharge(input.txid);
    if (existing) {
      if (existing.amountCents !== input.amountCents)
        throw new PixError("TXID_CONFLICT", "txid already used for another amount", { txid: input.txid });
      return this.current(existing);
    }
    const createdAt = this.now();
    const charge: PixCharge = {
      provider: "mock",
      txid: input.txid,
      state: "active",
      amountCents: input.amountCents,
      qrPayload: `MOCK.PIX/v1/${input.txid}/${centsToDecimal(input.amountCents)}`,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + input.expiresInSeconds * 1000),
      revision: 0,
    };
    this.store.putCharge(charge);
    return copy(charge);
  }

  async getCharge(txid: string): Promise<PixCharge> {
    assertTxid(txid);
    const charge = this.store.getCharge(txid);
    if (!charge) throw new PixError("CHARGE_NOT_FOUND", "no such Pix charge", { txid });
    return this.current(charge);
  }

  async cancelCharge(txid: string): Promise<PixCharge> {
    assertTxid(txid);
    const stored = this.store.getCharge(txid);
    if (!stored) throw new PixError("CHARGE_NOT_FOUND", "no such Pix charge", { txid });
    const charge = this.current(stored);
    if (charge.state !== "active") return charge;
    const cancelled: PixCharge = { ...charge, state: "cancelled", revision: charge.revision + 1 };
    this.store.putCharge(cancelled);
    return copy(cancelled);
  }

  async getReceivedPix(e2eId: string): Promise<ReceivedPix | null> {
    assertE2eId(e2eId);
    const pix = this.store.getPix(e2eId);
    return pix ? { ...pix, paidAt: new Date(pix.paidAt), refunds: pix.refunds.map(copyRefund) } : null;
  }

  async listReceivedPix(from: Date, to: Date, page = 0): Promise<ReceivedPixPage> {
    assertListWindow(from, to, page);
    const inWindow = this.store
      .listPix()
      .filter((p) => p.paidAt.getTime() >= from.getTime() && p.paidAt.getTime() <= to.getTime())
      .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
    const pageCount = Math.ceil(inWindow.length / LIST_PAGE_SIZE);
    const payments = inWindow
      .slice(page * LIST_PAGE_SIZE, (page + 1) * LIST_PAGE_SIZE)
      .map((p) => ({ ...p, paidAt: new Date(p.paidAt), refunds: p.refunds.map(copyRefund) }));
    return { payments, page, pageCount };
  }

  /** No bank calls the mock, so there is no client certificate to require; the shared secret still is. */
  parseWebhook(delivery: PixWebhookDelivery): PixWebhookBatch {
    return checkWebhookDelivery(this.webhookSecret, delivery, false);
  }

  /**
   * Local runs and tests only: a payer pays. Records the Pix (so
   * `getReceivedPix` confirms it), marks a fully paid active charge paid, and
   * returns the webhook body the bank would send, in the BCB format.
   */
  simulatePayment(payment: SimulatedPayment): { pix: ReceivedPix; webhookBody: string } {
    let amountCents = payment.amountCents;
    let charge: PixCharge | undefined;
    if (payment.txid !== undefined) {
      assertTxid(payment.txid);
      charge = this.store.getCharge(payment.txid);
      if (!charge) throw new PixError("CHARGE_NOT_FOUND", "no such Pix charge", { txid: payment.txid });
      charge = this.current(charge);
      if (charge.state !== "active")
        throw new PixError("INVALID_INPUT", `charge is ${charge.state}, it cannot be paid`, {
          txid: payment.txid,
        });
      amountCents ??= charge.amountCents;
    }
    if (amountCents === undefined || !Number.isSafeInteger(amountCents) || amountCents <= 0)
      throw new PixError("INVALID_INPUT", "amount must be whole centavos above zero");

    const paidAt = this.now();
    const pix: ReceivedPix = {
      e2eId: this.newE2eId(paidAt),
      txid: payment.txid ?? null,
      amountCents,
      paidAt,
      pixKey: MOCK_PIX_KEY,
      payerInfo: payment.payerInfo ?? null,
      payerNameMasked: maskPayerName(payment.payerName),
      refunds: [],
    };
    this.store.putPix(pix);
    if (charge && amountCents >= charge.amountCents) this.store.putCharge({ ...charge, state: "paid" });

    const entry: Record<string, unknown> = {
      endToEndId: pix.e2eId,
      valor: centsToDecimal(amountCents),
      chave: MOCK_PIX_KEY,
      horario: paidAt.toISOString(),
    };
    if (pix.txid) entry.txid = pix.txid;
    if (payment.payerInfo) entry.infoPagador = payment.payerInfo;
    if (payment.payerName) entry.pagador = { nome: payment.payerName };
    return { pix, webhookBody: JSON.stringify({ pix: [entry] }) };
  }

  /** The charge with expiry applied: an active charge past its time reads as expired, as the bank removes it. */
  private current(charge: PixCharge): PixCharge {
    if (charge.state === "active" && this.now().getTime() >= charge.expiresAt.getTime()) {
      const expired = { ...charge, state: "expired" as const };
      this.store.putCharge(expired);
      return copy(expired);
    }
    return copy(charge);
  }

  /** "E" + ISPB 00000000 + yyyyMMddHHmm (UTC) + 11 random letters and digits. */
  private newE2eId(at: Date): string {
    const stamp = at.toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const tail = [...randomBytes(11)].map((b) => alphabet[b % alphabet.length]).join("");
    return `E${MOCK_ISPB}${stamp}${tail}`;
  }
}
