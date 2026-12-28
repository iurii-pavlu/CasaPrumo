/**
 * Money (docs/BACKEND.md §2 "Payments" and "Finance", §3, §4.4, B-05a): Pix
 * charges, payments, the unmatched-Pix inbox, the ledger, pay models, payouts
 * with their per-order accruals, and partner commissions.
 *
 * All amounts are integer centavos (`bigint`), rates basis points (invariant 1).
 * Business records are soft-deleted where the ledger needs it; payments and
 * charges are never deleted: a payment recorded by mistake is `reversed` by the
 * owner, money given back is a row of `payment_refunds` (S1).
 *
 * In the database: one active Pix charge per order, unique `txid` in the bank
 * format, unique `e2e_id` (invariants 3, 4); a payment that names a charge
 * belongs to the same order and carries its `txid`; at COMMIT, an order's
 * status agrees with its confirmed payments and its open charge (invariant 2,
 * deferred triggers in migration 0006). The services (B-23, B-24, B-25a, B-27,
 * B-42) do the matching, accrual and journal entries.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import {
  commissionKind,
  commissionStatus,
  ledgerCategory,
  ledgerType,
  overpaymentKind,
  overpaymentStatus,
  paymentMethod,
  paymentStatus,
  payModelType,
  payoutStatus,
  pixChargeStatus,
  pixProvider,
  refundOrderAction,
  refundSource,
  unmatchedReason,
} from "./enums";
import { cities } from "./geography";
import { orderInstallers, orders } from "./orders";
import { users } from "./people";
import { files } from "./platform";
import { partners } from "./sales";

/** Pix `txid` rule of the BCB API, as BACKEND §3 invariant 3 states it. */
const txidFormat = "^[a-zA-Z0-9]{26,35}$";

/** Pix EndToEndId: `E` + payer bank ISPB (8 digits) + yyyyMMddHHmm (12) + 11 letters or digits. */
const e2eIdFormat = "^E[0-9]{8}[0-9]{12}[a-zA-Z0-9]{11}$";

/**
 * Immediate Pix charge (`cob`) created at Finish (BACKEND §4.4, B-23). Only one
 * `active` charge per order; a new one for the remainder of a partial payment
 * comes after the old one is closed.
 */
export const pixCharges = pgTable(
  "pix_charges",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    txid: text("txid").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    expiresAt: instant("expires_at").notNull(),
    status: pixChargeStatus("status").notNull().default("active"),
    /** Pix "copia e cola" text the QR encodes; never logged in full. */
    qrPayload: text("qr_payload"),
    provider: pixProvider("provider").notNull().default("inter"),
    /** When the matching payment arrived. */
    paidAt: instant("paid_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("pix_charges_txid_key").on(t.txid),
    // Invariant 3: one active charge per order.
    uniqueIndex("pix_charges_one_active_per_order")
      .on(t.orderId)
      .where(sql`${t.status} = 'active'`),
    // Target of the payments → charge foreign key: a payment names its charge, order and txid together.
    unique("pix_charges_id_order_txid_key").on(t.id, t.orderId, t.txid),
    check("pix_charges_txid_format", sql`${t.txid} ~ '${sql.raw(txidFormat)}'`),
    check("pix_charges_amount_positive", sql`${t.amountCents} > 0`),
    check("pix_charges_expires_after_created", sql`${t.expiresAt} > ${t.createdAt}`),
    check("pix_charges_paid_at", sql`(${t.status} = 'paid') = (${t.paidAt} is not null)`),
  ],
);

/**
 * Money received from a client. Pix arrives by webhook or the reconcile job
 * (B-24, B-25a), idempotent by `e2e_id` (invariant 4); cash, card and transfer
 * are recorded by the owner. A Pix that matches no charge has no order and an
 * `unmatched_payments` row until someone matches it.
 */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    /** The charge this Pix paid, when it matched one. */
    pixChargeId: uuid("pix_charge_id"),
    method: paymentMethod("method").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    status: paymentStatus("status").notNull().default("confirmed"),
    /** As the bank sent it; may name no charge or an unknown one. */
    txid: text("txid"),
    /** Pix EndToEndId: one payment per Pix, whatever the webhook replays. */
    e2eId: text("e2e_id"),
    /** When the money arrived (bank time), or the day the owner recorded. */
    paidAt: instant("paid_at").notNull(),
    /** e.g. «Bea*** R*****»; the full name is never stored. */
    payerNameMasked: text("payer_name_masked"),
    /** Where the raw provider payload is kept (job run, file key), not the payload. */
    rawRef: text("raw_ref"),
    /** Who recorded a manual payment; null for the bank. */
    recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "restrict" }),
    /** The owner's cancel of a payment recorded by mistake (S1): when, who and why. */
    reversedAt: instant("reversed_at"),
    reversedBy: uuid("reversed_by").references(() => users.id, { onDelete: "restrict" }),
    reversalReason: text("reversal_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("payments_e2e_id_key").on(t.e2eId),
    // Target of the refunds' foreign key: a refund belongs to its payment's order.
    unique("payments_id_order_key").on(t.id, t.orderId),
    index("payments_order_idx").on(t.orderId),
    index("payments_paid_at_idx").on(t.paidAt),
    index("payments_txid_idx").on(t.txid),
    foreignKey({
      name: "payments_pix_charge_fk",
      columns: [t.pixChargeId, t.orderId, t.txid],
      foreignColumns: [pixCharges.id, pixCharges.orderId, pixCharges.txid],
    }).onDelete("restrict"),
    check("payments_amount_positive", sql`${t.amountCents} > 0`),
    check("payments_txid_format", sql`${t.txid} is null or ${t.txid} ~ '${sql.raw(txidFormat)}'`),
    check("payments_e2e_id_format", sql`${t.e2eId} is null or ${t.e2eId} ~ '${sql.raw(e2eIdFormat)}'`),
    // Every Pix carries its EndToEndId; txid and e2e_id belong to Pix only.
    check(
      "payments_pix_ids",
      sql`(${t.method} = 'pix') = (${t.e2eId} is not null) and (${t.txid} is null or ${t.method} = 'pix')`,
    ),
    // A payment that names a charge names its order and txid too, so the foreign key checks all three.
    check(
      "payments_charge_complete",
      sql`${t.pixChargeId} is null or (${t.orderId} is not null and ${t.txid} is not null)`,
    ),
    // Only a Pix can arrive without an order (the unmatched inbox).
    check("payments_order_unless_pix", sql`${t.orderId} is not null or ${t.method} = 'pix'`),
    // A cancelled payment says when, by whom and why (5–300 characters); nothing else carries them.
    check(
      "payments_reversed",
      sql`(${t.status} = 'reversed') = (${t.reversedAt} is not null)
        and (${t.reversedAt} is null) = (${t.reversedBy} is null)
        and (${t.reversedAt} is null) = (${t.reversalReason} is null)
        and (${t.reversalReason} is null or length(trim(${t.reversalReason})) between 5 and 300)`,
    ),
  ],
);

/**
 * Money that went back to the client from one payment (S1, docs/plans/s1-refunds.md):
 * a Pix devolução the bank reports, or cash, card or transfer given back and
 * typed by the owner. A payment's refunds never exceed it (service and trigger).
 * An order's received money is its confirmed payments less their refunds.
 */
export const paymentRefunds = pgTable(
  "payment_refunds",
  {
    id: id(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    /** The payment's order; null while the payment is a Pix on no order («Pix без заказа»). */
    orderId: uuid("order_id"),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    /** The bank's time of the devolução, or the moment the owner gave the money back. */
    refundedAt: instant("refunded_at").notNull(),
    source: refundSource("source").notNull(),
    /**
     * How the owner gave the money back (cash, card, transfer, or `pix`: an
     * ordinary Pix from the bank app, not a devolução); null for the bank's.
     */
    method: paymentMethod("method"),
    /** The devolução's id in the bank's record (`bank` only). */
    bankRefundId: text("bank_refund_id"),
    /** The owner's decision for the order; null until decided (a bank refund). */
    orderAction: refundOrderAction("order_action"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "restrict" }),
    decidedAt: instant("decided_at"),
    /** The owner's reason, 5–300 characters; for a bank refund set when the owner decides. */
    reason: text("reason"),
    recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "restrict" }),
    /** The owner's cancel of a refund typed by mistake: when, who and why. It then counts for nothing. */
    reversedAt: instant("reversed_at"),
    reversedBy: uuid("reversed_by").references(() => users.id, { onDelete: "restrict" }),
    reversalReason: text("reversal_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payment_refunds_payment_idx").on(t.paymentId),
    index("payment_refunds_order_idx").on(t.orderId),
    // The devolução's id is chosen by whoever asks for it: unique per Pix, not across the bank (S1d review).
    uniqueIndex("payment_refunds_bank_refund_key").on(t.paymentId, t.bankRefundId),
    foreignKey({
      name: "payment_refunds_payment_fk",
      columns: [t.paymentId, t.orderId],
      foreignColumns: [payments.id, payments.orderId],
    }).onDelete("restrict"),
    check("payment_refunds_amount_positive", sql`${t.amountCents} > 0`),
    // The bank's refund has its id and no method; the owner's has a method and no id.
    check(
      "payment_refunds_source",
      sql`case ${t.source}
        when 'bank' then ${t.bankRefundId} is not null and ${t.method} is null
        else ${t.bankRefundId} is null and ${t.method} is not null and ${t.recordedBy} is not null
      end`,
    ),
    // A cancelled refund says when, by whom and why (5–300 characters); only the owner's is cancelled.
    check(
      "payment_refunds_reversed",
      sql`(${t.reversedAt} is null) = (${t.reversedBy} is null)
        and (${t.reversedAt} is null) = (${t.reversalReason} is null)
        and (${t.reversalReason} is null or length(trim(${t.reversalReason})) between 5 and 300)
        and (${t.reversedAt} is null or ${t.source} = 'owner')`,
    ),
    // A decision names who, when and why; the owner's refund is decided as it is recorded. A
    // bank refund waits for the owner's decision (no action) unless it needs none (`none`, set by
    // the server: a refund on no order, or of money above the order's amount). A refund on no
    // order needs no decision; a cancelled refund keeps its decision when its Pix goes back to the
    // inbox and the refund loses its order with it.
    check(
      "payment_refunds_decided",
      sql`(${t.decidedBy} is null) = (${t.decidedAt} is null)
        and (${t.decidedBy} is null or ${t.orderAction} is not null)
        and (${t.decidedBy} is null or ${t.reason} is not null)
        and (${t.orderAction} is null or ${t.orderAction} = 'none' or ${t.decidedBy} is not null)
        and (${t.source} = 'bank' or ${t.decidedBy} is not null)
        and (${t.orderId} is not null or ${t.orderAction} is not distinct from 'none' or ${t.reversedAt} is not null)`,
    ),
    check("payment_refunds_reason", sql`${t.reason} is null or length(trim(${t.reason})) between 5 and 300`),
  ],
);

/**
 * A devolução the bank reports that does not fit its Pix (S1d, docs/plans/s1-refunds.md
 * § "One refund, two sources"): the payment's live refunds plus this one would be more than the
 * Pix, usually because the owner also typed the same money as an ordinary refund. The booking
 * never stops for it: the devolução gets no `payment_refunds` row, the owner is told, and this
 * row waits until the devolução fits (the owner cancels the typed refund) and is booked.
 * Written by the server only.
 */
export const paymentRefundClashes = pgTable(
  "payment_refund_clashes",
  {
    id: id(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    /** The Pix's EndToEndId: the bank's record is read again by it. */
    e2eId: text("e2e_id").notNull(),
    /** The devolução's id in the bank's record; one waiting row per devolução. */
    bankRefundId: text("bank_refund_id").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    /** The payment's live refunds when the clash was found. */
    liveRefundsCents: bigint("live_refunds_cents", { mode: "number" }).notNull(),
    detectedAt: instant("detected_at").notNull(),
    /** The bank's own time of the devolução (`horario`), when it sent one (S1d-6: the rest is booked on it). */
    bankRefundedAt: instant("bank_refunded_at"),
    /**
     * Set when the devolução was booked after all (its bank `payment_refunds` row), or when the owner
     * matched it to money they typed (S1d-5, S1d-6: the first typed row; every typed row it is
     * matched to, with its part, is in `payment_refund_clash_matches`).
     */
    resolvedAt: instant("resolved_at"),
    resolvedRefundId: uuid("resolved_refund_id").references(() => paymentRefunds.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("payment_refund_clashes_bank_refund_key").on(t.paymentId, t.bankRefundId),
    index("payment_refund_clashes_open_idx")
      .on(t.paymentId)
      .where(sql`${t.resolvedAt} is null`),
    check("payment_refund_clashes_amount_positive", sql`${t.amountCents} > 0 and ${t.liveRefundsCents} >= 0`),
    check(
      "payment_refund_clashes_resolved",
      sql`(${t.resolvedAt} is null) = (${t.resolvedRefundId} is null)`,
    ),
  ],
);

/**
 * The owner's word that a bank refund kept as a clash is money they typed (S1d-5, S1d-6): one row
 * for each typed refund the devolução is matched to, with the part of the devolução it takes. One
 * devolução may be several typed refunds, and one typed refund several devoluções; a typed refund's
 * live rows never add up to more than it. Cancelling a matched typed refund releases every row of
 * its clashes (`released_at`), which then wait again; rows are never removed.
 */
export const paymentRefundClashMatches = pgTable(
  "payment_refund_clash_matches",
  {
    id: id(),
    clashId: uuid("clash_id")
      .notNull()
      .references(() => paymentRefundClashes.id, { onDelete: "restrict" }),
    refundId: uuid("refund_id")
      .notNull()
      .references(() => paymentRefunds.id, { onDelete: "restrict" }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    matchedBy: uuid("matched_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    releasedAt: instant("released_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payment_refund_clash_matches_clash_idx").on(t.clashId),
    index("payment_refund_clash_matches_refund_idx")
      .on(t.refundId)
      .where(sql`${t.releasedAt} is null`),
    uniqueIndex("payment_refund_clash_matches_live_key")
      .on(t.clashId, t.refundId)
      .where(sql`${t.releasedAt} is null`),
    check("payment_refund_clash_matches_amount_positive", sql`${t.amountCents} > 0`),
  ],
);

/** Inbox of received Pix that matched no charge (BACKEND §4.4, B-25a). */
export const unmatchedPayments = pgTable(
  "unmatched_payments",
  {
    id: id(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    reason: unmatchedReason("reason").notNull(),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "restrict" }),
    resolvedAt: instant("resolved_at"),
    /** What the owner did, e.g. «оплата #0139, клиент платил с карты мужа». */
    resolutionNote: text("resolution_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("unmatched_payments_payment_key").on(t.paymentId),
    index("unmatched_payments_open_idx")
      .on(t.createdAt)
      .where(sql`${t.resolvedAt} is null`),
    check("unmatched_payments_resolved", sql`(${t.resolvedBy} is null) = (${t.resolvedAt} is null)`),
  ],
);

/**
 * Pay model of a person, versioned by `effective_from` (BACKEND §1, §2; Settings →
 * Company, Team). `params` by type, all integers:
 * - `fixed`: `{ "monthly_cents": 300000 }`
 * - `fixed_plus_bonus`: `{ "monthly_cents": 250000, "bonus_per_order_cents": 3000, "bonus_after_orders": 20 }`
 * - `pct_of_job`: `{ "share_bp": 4000 }` (share of the order amount, split by `order_installers.share_bp`)
 */
export const payModels = pgTable(
  "pay_models",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    type: payModelType("type").notNull(),
    params: jsonb("params").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("pay_models_user_effective_key").on(t.userId, t.effectiveFrom),
    // CASE, so a missing or non-number field never reaches the casts; coalesce, so a missing field
    // (NULL) fails instead of passing the check.
    check(
      "pay_models_params",
      sql`coalesce(case
        when jsonb_typeof(${t.params}) <> 'object' then false
        when ${t.type} = 'pct_of_job' then
          jsonb_typeof(${t.params} -> 'share_bp') = 'number'
          and (${t.params} ->> 'share_bp') ~ '^[0-9]+$'
          and (${t.params} ->> 'share_bp')::numeric between 1 and 10000
        when ${t.type} = 'fixed' then
          jsonb_typeof(${t.params} -> 'monthly_cents') = 'number'
          and (${t.params} ->> 'monthly_cents') ~ '^[0-9]+$'
        else
          jsonb_typeof(${t.params} -> 'monthly_cents') = 'number'
          and (${t.params} ->> 'monthly_cents') ~ '^[0-9]+$'
          and jsonb_typeof(${t.params} -> 'bonus_per_order_cents') = 'number'
          and (${t.params} ->> 'bonus_per_order_cents') ~ '^[0-9]+$'
          and jsonb_typeof(${t.params} -> 'bonus_after_orders') = 'number'
          and (${t.params} ->> 'bonus_after_orders') ~ '^[0-9]+$'
      end, false)`,
    ),
  ],
);

/**
 * What a person is owed for a period, and whether it was paid (Finance →
 * Payouts, A-24a). The owner marks it paid with the proof; that also writes a
 * `payouts` ledger expense (B-27).
 */
export const payouts = pgTable(
  "payouts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    /** Planned payout day. */
    dueOn: date("due_on").notNull(),
    /** Accrued so far; for `pct_of_job` the sum of the accruals below. */
    amountCents: bigint("amount_cents", { mode: "number" }).notNull().default(0),
    status: payoutStatus("status").notNull().default("due"),
    paidAt: instant("paid_at"),
    method: paymentMethod("method"),
    proofFileId: uuid("proof_file_id").references(() => files.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("payouts_user_period_key").on(t.userId, t.periodStart),
    // Target of the accruals → payout foreign key: an accrual belongs to the payout's person.
    unique("payouts_id_user_key").on(t.id, t.userId),
    index("payouts_status_due_idx").on(t.status, t.dueOn),
    check("payouts_amount", sql`${t.amountCents} >= 0`),
    check("payouts_period", sql`${t.periodEnd} >= ${t.periodStart}`),
    check(
      "payouts_paid",
      sql`(${t.status} = 'paid') = (${t.paidAt} is not null) and (${t.status} <> 'paid' or ${t.method} is not null)`,
    ),
  ],
);

/**
 * One installer's pay for one paid order (BACKEND §4.4 "installer payout
 * accrual", B-24). Unique per order and installer, so a replayed webhook never
 * accrues twice; the installer must be on the order.
 */
export const payoutAccruals = pgTable(
  "payout_accruals",
  {
    id: id(),
    payoutId: uuid("payout_id").notNull(),
    orderId: uuid("order_id").notNull(),
    userId: uuid("user_id").notNull(),
    payModelId: uuid("pay_model_id").references(() => payModels.id, { onDelete: "restrict" }),
    /** Order amount the pay is a share of. */
    baseCents: bigint("base_cents", { mode: "number" }).notNull(),
    /** Pay model share × the installer's share of the order, in basis points. */
    rateBp: integer("rate_bp").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payout_accruals_order_user_key").on(t.orderId, t.userId),
    index("payout_accruals_payout_idx").on(t.payoutId),
    foreignKey({
      name: "payout_accruals_payout_fk",
      columns: [t.payoutId, t.userId],
      foreignColumns: [payouts.id, payouts.userId],
    }).onDelete("restrict"),
    foreignKey({
      name: "payout_accruals_order_installer_fk",
      columns: [t.orderId, t.userId],
      foreignColumns: [orderInstallers.orderId, orderInstallers.userId],
    }).onDelete("restrict"),
    check("payout_accruals_base", sql`${t.baseCents} >= 0`),
    check("payout_accruals_rate", sql`${t.rateBp} between 0 and 10000`),
    check("payout_accruals_amount", sql`${t.amountCents} >= 0`),
  ],
);

/**
 * Commission owed to a partner for an order of one of their clients. Rate and
 * base are copied from the partner terms and the order at accrual, so a later
 * change of terms does not rewrite history. Accrued when the order is paid,
 * paid out by the owner with one ledger expense, cancelled with a reason
 * (B-42, `src/server/partners/commissions.ts`).
 */
export const partnerCommissions = pgTable(
  "partner_commissions",
  {
    id: id(),
    partnerId: uuid("partner_id")
      .notNull()
      .references(() => partners.id, { onDelete: "restrict" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    baseCents: bigint("base_cents", { mode: "number" }).notNull(),
    rateBp: integer("rate_bp").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    status: commissionStatus("status").notNull().default("accrued"),
    /**
     * `accrual` (one per order, when it is paid) or the owner's `correction`
     * (B-42d): a row of its own, plus or minus, with a reason, paid in a
     * later payout; a paid row is never rewritten. `top_up` (B-42e): the
     * commission on money that came after the owner marked the order paid by
     * hand, one per such payment, at the accrual's partner and rate.
     */
    kind: commissionKind("kind").notNull().default("accrual"),
    /** The owner's reason, for a correction (5–300 characters). */
    reason: text("reason"),
    /**
     * The later payment that brought the money a `top_up` is for (B-42e): one
     * top-up per payment, ever, so a replayed booking cannot top up twice.
     */
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "restrict" }),
    /**
     * S1: the payment whose cancel cancelled this row (the order stopped being
     * paid by it). Null on a row the owner cancelled, and on every live row.
     * A top-up cancelled with its payment no longer counts as handled, and a
     * re-accrual reuses the partner and rate of an accrual cancelled this way.
     */
    cancelledByPaymentId: uuid("cancelled_by_payment_id").references(() => payments.id, {
      onDelete: "restrict",
    }),
    /** S1b: the refund an automatic correction was made for; null on every other row. */
    refundId: uuid("refund_id").references(() => paymentRefunds.id, { onDelete: "restrict" }),
    /** S1c-2: a correction that withholds an overpayment, or gives part of it back. */
    overpaymentId: uuid("overpayment_id").references((): AnyPgColumn => overpayments.id, {
      onDelete: "restrict",
    }),
    paidAt: instant("paid_at"),
    method: paymentMethod("method"),
    proofFileId: uuid("proof_file_id").references(() => files.id, { onDelete: "restrict" }),
    /**
     * The ledger expense of the payout that paid it (B-42): one payout to a
     * partner pays one or more commissions with one expense row.
     */
    ledgerEntryId: uuid("ledger_entry_id").references((): AnyPgColumn => ledgerEntries.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("partner_commissions_ledger_idx").on(t.ledgerEntryId),
    check("partner_commissions_paid_ledger", sql`(${t.status} = 'paid') = (${t.ledgerEntryId} is not null)`),
    // One live commission per order; a cancelled one can be replaced.
    uniqueIndex("partner_commissions_one_per_order")
      .on(t.orderId)
      .where(sql`${t.status} <> 'cancelled' and ${t.kind} = 'accrual'`),
    index("partner_commissions_partner_idx").on(t.partnerId, t.status),
    // A top-up names its payment, nothing else does; one top-up per payment, cancelled ones too,
    // except one cancelled with its payment (S1): the same Pix matched again earns its top-up.
    uniqueIndex("partner_commissions_top_up_payment")
      .on(t.paymentId)
      .where(sql`${t.cancelledByPaymentId} is null`),
    check(
      "partner_commissions_cancelled_by_payment",
      sql`${t.cancelledByPaymentId} is null or ${t.status} = 'cancelled'`,
    ),
    check("partner_commissions_refund", sql`${t.refundId} is null or ${t.kind} = 'correction'`),
    check(
      "partner_commissions_overpayment",
      sql`${t.overpaymentId} is null or (${t.kind} = 'correction' and ${t.refundId} is null)`,
    ),
    check("partner_commissions_top_up_payment", sql`(${t.kind} = 'top_up') = (${t.paymentId} is not null)`),
    check("partner_commissions_base", sql`${t.baseCents} >= 0`),
    check("partner_commissions_rate", sql`${t.rateBp} between 0 and 10000`),
    // An accrual is never negative; a correction is never zero and has its reason; a top-up is
    // always above zero and has none.
    check(
      "partner_commissions_amount",
      sql`case ${t.kind}
            when 'accrual' then ${t.amountCents} >= 0 and ${t.reason} is null
            when 'correction' then ${t.amountCents} <> 0 and ${t.reason} is not null
            else ${t.amountCents} > 0 and ${t.reason} is null end`,
    ),
    check(
      "partner_commissions_paid",
      sql`(${t.status} = 'paid') = (${t.paidAt} is not null) and (${t.status} <> 'paid' or ${t.method} is not null)`,
    ),
  ],
);

/**
 * The books: income, expenses and investments (Finance, P&L, BACKEND §2).
 * Amounts are positive and the type gives the sign, except a refund's line
 * (S1): income below zero, so every income sum nets it. Investments move cash
 * but stay out of P&L. Income from a payment and the expense of a payout link
 * to them, once each.
 */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: id(),
    type: ledgerType("type").notNull(),
    category: ledgerCategory("category").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    /** Business date in America/Sao_Paulo. */
    date: date("date").notNull(),
    method: paymentMethod("method"),
    description: text("description").notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "restrict" }),
    payoutId: uuid("payout_id").references(() => payouts.id, { onDelete: "restrict" }),
    /** The refund this minus line books (S1): income with a negative amount. */
    refundId: uuid("refund_id").references(() => paymentRefunds.id, { onDelete: "restrict" }),
    /** Receipt or invoice. */
    attachmentId: uuid("attachment_id").references(() => files.id, { onDelete: "restrict" }),
    /** P&L dimensions where no order gives them. */
    cityId: uuid("city_id").references(() => cities.id, { onDelete: "restrict" }),
    /** Who did the work or spent the money. */
    personId: uuid("person_id").references(() => users.id, { onDelete: "restrict" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    index("ledger_entries_date_idx").on(t.date, t.type),
    index("ledger_entries_order_idx").on(t.orderId),
    // A payment is income once, a payout an expense once (A-24b: matching a Pix later updates that row).
    uniqueIndex("ledger_entries_payment_key")
      .on(t.paymentId)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("ledger_entries_payout_key")
      .on(t.payoutId)
      .where(sql`${t.deletedAt} is null`),
    // A refund is booked once, as a minus line in income (S1, the owner's rule 1).
    uniqueIndex("ledger_entries_refund_key")
      .on(t.refundId)
      .where(sql`${t.deletedAt} is null`),
    // Amounts are positive, except a refund's line, which is income below zero.
    check(
      "ledger_entries_amount_positive",
      sql`case when ${t.refundId} is null then ${t.amountCents} > 0
        else ${t.amountCents} < 0 and ${t.type} = 'income' and ${t.paymentId} is null end`,
    ),
    // Categories of PLANNER_DEV Appendix A by type (`ledgerCategories` in src/demo/finance.ts).
    check(
      "ledger_entries_category_type",
      sql`case ${t.type}
        when 'income' then ${t.category} in ('services', 'measurementVisit')
        when 'expense' then ${t.category} in ('ads', 'consumables', 'fuel', 'tools', 'software', 'protection', 'taxes', 'payouts', 'other')
        else ${t.category} in ('tools', 'other')
      end`,
    ),
    check("ledger_entries_payment_income", sql`${t.paymentId} is null or ${t.type} = 'income'`),
    check(
      "ledger_entries_payout_expense",
      sql`${t.payoutId} is null or (${t.type} = 'expense' and ${t.category} = 'payouts')`,
    ),
  ],
);

/**
 * S1c: what was paid out for an order's share that is no longer owed (docs/plans/s1-refunds.md
 * § "Overpayments"). One row per share (an installer, or the order's partner) while it is open or
 * withheld; `paid_cents` is what was paid for the share (a partner's paid rows plus the owner's
 * corrections kept with them), `amount_cents` what of it is not owed now. Written by the server
 * when an order stops being paid with shares already paid out; recomputed when the order is paid
 * again, and closed once nothing of it is overpaid. One open row per share; the owner's decisions (withheld,
 * waived) stand beside it and only ever go down (S1c-2). Read by the owner and the accountant (an
 * installer his own); written by the owner and the server; never deleted.
 */
export const overpayments = pgTable(
  "overpayments",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    kind: overpaymentKind("kind").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    partnerId: uuid("partner_id").references(() => partners.id, { onDelete: "restrict" }),
    /** The payment that stopped paying the order: cancelled as a mistake, or refunded. */
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    /** The refund that did it, when it was a refund. */
    refundId: uuid("refund_id").references(() => paymentRefunds.id, { onDelete: "restrict" }),
    paidCents: bigint("paid_cents", { mode: "number" }).notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    status: overpaymentStatus("status").notNull().default("open"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "restrict" }),
    decidedAt: instant("decided_at"),
    /** The owner's reason (withheld, waived), or why it closed. */
    reason: text("reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("overpayments_live_share")
      .on(t.orderId, t.kind, sql`coalesce(${t.userId}, ${t.partnerId})`)
      .where(sql`${t.status} = 'open'`),
    index("overpayments_status_idx").on(t.status, t.createdAt),
    check(
      "overpayments_share",
      sql`case ${t.kind} when 'installer' then ${t.userId} is not null and ${t.partnerId} is null
        else ${t.partnerId} is not null and ${t.userId} is null end`,
    ),
    check("overpayments_amount", sql`${t.amountCents} > 0 and ${t.amountCents} <= ${t.paidCents}`),
    check(
      "overpayments_decided",
      sql`(${t.decidedBy} is null) = (${t.decidedAt} is null)
        and (${t.status} not in ('withheld', 'waived') or ${t.decidedBy} is not null)
        and (${t.status} <> 'open' or (${t.decidedBy} is null and ${t.reason} is null))
        and (${t.status} = 'open' or ${t.reason} is not null)
        and (${t.reason} is null or length(trim(${t.reason})) between 5 and 300)`,
    ),
  ],
);

/**
 * S1c-2: a change to an installer's payout that is not an order's accrual: an overpayment withheld
 * (below 0) or the part of a withheld one given back once the order owes it again (above 0). A
 * payout's amount is its accruals plus its adjustments. Read and written as `payout_accruals`;
 * never deleted.
 */
export const payoutAdjustments = pgTable(
  "payout_adjustments",
  {
    id: id(),
    payoutId: uuid("payout_id").notNull(),
    userId: uuid("user_id").notNull(),
    overpaymentId: uuid("overpayment_id")
      .notNull()
      .references(() => overpayments.id, { onDelete: "restrict" }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("payout_adjustments_payout_idx").on(t.payoutId),
    index("payout_adjustments_overpayment_idx").on(t.overpaymentId),
    foreignKey({
      name: "payout_adjustments_payout_fk",
      columns: [t.payoutId, t.userId],
      foreignColumns: [payouts.id, payouts.userId],
    }).onDelete("restrict"),
    check("payout_adjustments_amount", sql`${t.amountCents} <> 0`),
    check("payout_adjustments_reason", sql`length(trim(${t.reason})) between 5 and 300`),
  ],
);
