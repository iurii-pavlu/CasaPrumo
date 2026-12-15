# ADR 0006 — Core schema part 3a (money): where it differs from BACKEND.md §2

Status: accepted · 15/12/2026 · task B-05a

## Context

B-05a builds the money tables of `docs/BACKEND.md` §2 ("Payments", "Finance"): `pix_charges`, `payments`, `unmatched_payments`, `ledger_entries`, `pay_models`, `payouts`, and partner commissions (B-42 in the roadmap, no table in §2). It also puts into the database the parts of §3 that fit a schema: invariant 2 (paid only when confirmed payments cover the amount, owner override audited), invariant 3 (one active Pix charge per order, `txid` format) and invariant 4 (idempotent by `e2e_id`). The services that write these rows come later (B-23 Pix charge, B-24 webhook, B-25a reconcile, B-27 ledger, B-42 commissions). `tax_rules` stays with the tax work (Phase D).

## Decision

Additions (nothing in §2 is removed):

- `orders.paid_override_by`, `orders.paid_override_reason`: the owner override of invariant 2. Both or neither, only on a `paid` order, the reason not blank. Who may set them (owner) and the journal entry are the service's job (B-14).
- A deferred check at COMMIT (migration 0006, constraint triggers on `orders`, `payments`, `pix_charges`): `paid` needs confirmed payments ≥ `final_amount_cents` unless overridden; `partially_paid` needs 0 < confirmed < amount; `awaiting_payment` needs no confirmed payment; an `active` charge only while the order is `awaiting_payment` or `partially_paid`. Deferred, so the webhook writes payment, charge and order in any order inside one transaction. It locks the order row first, as 0004 does, so two payments on one order are checked one after the other. The check function is SECURITY DEFINER, so it sees every payment of the order once row-level security (B-11) hides some rows from a session.
- `pix_charges.provider` is `inter` or `mock` (§2 says `'inter'`): charges from the mock adapter stay recognisable until the Inter account exists (owner, 15/12/2026). `pix_charges.paid_at`.
- `payments.pix_charge_id`: the charge a Pix matched. A composite foreign key `(pix_charge_id, order_id, txid)` → `pix_charges` makes a matched payment carry the charge's own order and txid. `payments.status` is `pending`, `confirmed` or `reversed` (only `confirmed` counts; a refund is `reversed`, never a delete). Every Pix has an `e2e_id` in the BCB format (`E` + ISPB + yyyyMMddHHmm + 11 characters); only a Pix may have no order (the unmatched inbox). `payments.recorded_by` for cash, card and transfer typed in by the owner. `raw_ref` is a text reference to where the raw payload is kept, never the payload.
- `unmatched_payments.reason` is an enum (`no_txid`, `unknown_txid`, `charge_closed` = txid of an expired, cancelled or already paid charge, `other`), one row per payment, plus `resolution_note`; `resolved_by` and `resolved_at` together.
- `ledger_entries`: `description`, `payment_id` (income from a payment, once: A-24b "matching a Pix later updates the same income record"), `payout_id` (the `payouts` expense of a paid payout, once), `city_id` and `person_id` for the P&L breakdown (the Finance screen has them), `created_by`, `deleted_at`. Categories are one enum and the database checks which type takes which (PLANNER_DEV Appendix A, `ledgerCategories`). Amounts are always positive; the type gives the sign.
- `pay_models.params` shape is checked per type: `fixed` `{monthly_cents}`, `fixed_plus_bonus` `{monthly_cents, bonus_per_order_cents, bonus_after_orders}` (PLANNER_DEV §5 "CLT fixed + per-order bonus above a threshold"), `pct_of_job` `{share_bp}`; all non-negative integers, `share_bp` 1–10000. One version per person and day.
- `payouts.period` is `period_start` and `period_end` (dates), plus `due_on`, `paid_at` and `method` (the Payouts tab shows them). One payout per person and period start; `paid` needs its time and method.
- New `payout_accruals`: one row per paid order and installer (base, rate, amount), unique per order and installer so a replayed webhook never accrues twice, linked to that installer's payout and to `order_installers` (the installer must be on the order). BACKEND §4.4 "installer payout accrual" needs this to be idempotent (§1).
- New `partner_commissions` (B-42 builds the logic): partner, order, base, rate and amount copied at accrual so a later change of terms does not rewrite history, status `accrued` / `paid` / `cancelled`, one live commission per order.
- Payments, charges and ledger entries are never deleted by the app: the app role has no DELETE on them (corrections are `reversed`, `cancelled`/`expired`, `deleted_at`).

Not in the database (the services check them, with tests): amounts that must match across tables (a charge and its payment, a payment and its ledger income, a payout and the sum of its accruals, a commission = base × rate), that a resolved unmatched payment got an order, that a commission's partner is the client's partner, and the `payment_method` value `boleto` that the Finance demo lists but no demo row uses (added by B-27 if needed).

Seed (`npm run db:seed`): every paid demo order gets a paid mock Pix charge and a confirmed Pix payment (invented txid `CPDEMO…` and EndToEndId with Banco Inter's ISPB), #0148 keeps its active charge, the installer gets the `pct_of_job` pay model of Settings (40%) and the December payout (R$ 2.420, due 05/01), and the Finance ledger is loaded with each order's Pix income linked to its payment. Accruals and commissions are not seeded: the demo has no per-order breakdown for them.

## Consequences

- A service that marks an order paid must insert the confirmed payment and close the charge in the same transaction, or COMMIT fails with `check_violation`. Tests that need the check before COMMIT use `SET CONSTRAINTS ALL IMMEDIATE`.
- Row-level security for payouts (installers see their own) comes with B-11; the money views for the agents with B-41b.
