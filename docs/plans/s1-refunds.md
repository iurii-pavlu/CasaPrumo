# S1: refunds and mistaken payments (design)

Finding S1 of the money-path review (B-47, `docs/reviews/money-path-b.md`). Today a refund is only reported: a Pix refund the bank sends is journalled (`refund_reported`, B-24a) and told to the owner (S2), a hand-recorded payment has no way back, and a payment recorded by mistake cannot be undone. The panel must not take real money until this is closed.

This file is the design for review. The code comes in the small PRs listed at the end; each moves its part into BACKEND §4.4 and updates this file.

## The owner's rules (22/12/2026)

The owner agreed to all of these («Согласен со всем», 22/12/2026, the coordinator's list of the recommended options):

1. **A refund is a minus line in income**, so revenue and the MEI ceiling are counted right. The accountant confirms the format later.
2. **After a refund the owner chooses each time** what happens to the order: reduce the order's amount (a discount or a compensation; the order stays paid at the new amount), wait for the money again (the order waits for its payment again), or close the order (after a full refund, as lost).
3. **Installer pay and partner commission:** what is not paid yet goes down by itself. What was already paid is shown to the owner as an overpayment, and the owner decides whether to withhold it.
4. **A payment recorded by mistake** (wrong order, amount, method or day) is cancelled only by the owner, with a reason, and then recorded again correctly. The journal keeps the trace; nothing is edited in place.
5. **A Pix the bank has already refunded in full when the panel first sees it:** the payment and its refund are both booked, the order does not become paid, and the owner gets the urgent message (S2).

A refund of an advance on an order the client called off (the review's point 6) follows from rule 2: the advance is refunded and the owner closes the order. Today such an order cannot be closed (`HAS_PAYMENTS`).

## Words

- **Received** money of an order = its confirmed payments less their refunds. Invariant 2 becomes: an order's money is its received money. Every place that sums confirmed payments today (the order's state, what is due, the Pix charge amount, the partner's commission base, the paid-order check of S4, the reporting views) reads received money instead, through one helper (`receivedCents`) and one SQL expression in the views.
- **Refund**: money that went back to the client from one payment. A payment can have several, together at most its amount.
- **Cancelled payment** (`payments.status` = `reversed`): a record that should never have been made. It counts for nothing, as if it was never recorded, and its income row is removed from the books (`deleted_at`, the row stays for the journal). Today `reversed` is documented as «Pix devolução or chargeback» and nothing writes it; S1 gives it this meaning, and a bank refund becomes a refund row instead.

## Data (one migration, in S1a)

- `payments`: `reversed_at`, `reversed_by` (the owner), `reversal_reason` (5–300 characters). Check: status `reversed` exactly when all three are set.
- New table `payment_refunds`:
  - `payment_id` and `order_id` (one foreign key to the payment's own `(id, order_id)`, so a refund always belongs to the payment's order);
  - `amount_cents` above 0; `refunded_at` (the bank's time, or the day the owner gave the money back);
  - `source`: `bank` (a Pix devolução read from the bank's record) or `owner` (cash, card or transfer given back, typed by the owner), with `method` for the owner's;
  - `bank_refund_id` (the devolução's id, unique, only for `bank`);
  - `order_action`: `reduce_amount`, `await_payment` or `close_order`, null until the owner decides; `decided_by`, `decided_at`;
  - `reason` (the owner's, 5–300 characters; for `bank` set when the owner decides), `recorded_by`, `created_at`.
  - The sum of a payment's refunds never exceeds the payment: checked in the service under the payment's row lock, and by a trigger, so no other writer can pass it.
- The order's money check of migration 0006 (`order_payment_state_check`, run at COMMIT) counts received money instead of confirmed payments, and a constraint trigger on `payment_refunds` runs it too. So a refund on a paid order without the order's new state is refused by the database, as the review found for a `reversed` payment (`docs/reviews/money-path-b.md`, S1). The service always decides the new state in the same transaction: a refund whose order action is still open moves a paid order to `partially_paid` (or `awaiting_payment` at 0 received) until the owner decides, like `await_payment`, and the owner's later `reduce_amount` makes it paid again at the new amount.
- Row security (B-11) on `payment_refunds`: read exactly as `payments` (the owner, the manager, the accountant, the server, and an installer for the orders it sees), because whoever sees an order's payments must see their refunds to get the amount due right; written by the owner and the server. The app role gets no DELETE, as for `payments` and `ledger_entries`.
- `ledger_entries`: `refund_id` (unique while live). A refund's row is type `income`, category `services` (or `measurementVisit` when its payment's row was), with a **negative** amount: the amount check becomes «above 0, or below 0 for a row that names a refund». The P&L, the MEI ceiling and every income sum then net it by themselves. The Операции tab shows it as «Возврат клиенту» and locks it like a payment's row. No new ledger category, so no enum change.

## The order's action after a refund (rule 2)

The owner picks it when recording the refund, or later for a bank refund (the order shows «Возврат: решите, что с заказом»). Until then a bank refund already counts in received money and in the books, and a paid order waits for the refunded money as with `await_payment` (the database check above needs a state that agrees with the money); only the order's amount and the shares wait for the owner.

| Action | Order | Installer pay | Partner commission | Margin |
| --- | --- | --- | --- | --- |
| **reduce_amount** | `final_amount_cents` − refund (never below what it still has received); stays paid if received ≥ the new amount | recomputed on the new amount (§ "Shares" below) | recomputed on the new received money | snapshot again in the same transaction |
| **await_payment** | back to `awaiting_payment` / `partially_paid`, `paid_at` cleared, the refund is due again; a new Pix QR comes from the next Finish or the owner's «Новый QR» | unchanged: the amount is the same and the work was done | unchanged until the order is paid again or the owner changes the action | unchanged |
| **close_order** | only when received money is 0 (a full refund): `lost` with the refusal reason the owner picks; the move to `lost` accepts it (`HAS_PAYMENTS` counts received money) | all of it goes (§ "Shares") | all of it goes | the snapshot row is removed with a journal entry |

On an order still in `job_scheduled` (an advance), `await_payment` keeps the order as it is (the advance is gone, Finish asks for the whole amount), `reduce_amount` lowers the agreed amount, `close_order` closes it. The owner may change an `await_payment` decision to `reduce_amount` or `close_order` while the order still waits for the money (a client who never pays again); every other decision is final.

## Shares (rule 3)

Whenever an order's amount or received money goes down (a refund decided as `reduce_amount` or `close_order`, or a cancelled payment that leaves the order unpaid):

- **Installer pay:** the target is what `accrueOrderPayouts` would accrue now (the new amount at the accrual's own pay model and share; 0 for a closed or unpaid order). An accrual whose payout is still `due` is lowered to it (or removed at 0), and the payout's amount with it, in the same transaction. When the payout is already paid, nothing is changed: an **overpayment** row is written (person, order, amount, «переплата мастеру R$ X»), the owner sees it on Payouts and decides: withhold it from that person's next payout (a minus line on the payout) or waive it, with a reason. An undecided overpayment is listed until decided.
- **Partner commission:** the target is `percentOf(min(received, final), rate)` at the order's accrual rate. Unpaid rows of the order are lowered by one automatic correction row (`kind` correction, reason «возврат клиенту R$ X» or «платёж отменён»), or cancelled when the target is 0 and nothing is paid. When the commission was already paid, the same overpayment row is written for the partner; withholding it is the existing correction (B-42d), netted in the next payout.
- Each change writes one journal entry on the order with before and after.

## Cancelling a payment recorded by mistake (rule 4)

- Owner only, a reason of 5–300 characters, the payment and amount the screen showed (else `STALE`). Refused for a payment that has refunds (`HAS_REFUNDS`: the refund is cancelled first, which is the same action on the refund).
- **Hand-recorded** (cash, card, transfer): the payment turns `reversed`, its income row is removed from the books, the order's state is computed again from received money. An order that is no longer paid loses `paid_at`; its shares go as above (unpaid ones removed, paid ones become overpayments). The owner then records the right payment with «Оплата получена»; that runs `onOrderPaid` again when the order turns paid, and the accruals and commission come back on the right figures.
- **A Pix matched from the inbox to the wrong order** (`matchUnmatchedPix`): the money did arrive, so the payment is not cancelled but moved back to «Pix без заказа» (`unmatched_payments` restored, the order's state computed again as above); the owner matches it again.
- **A Pix booked from its own QR** (matched by txid): its amount, day and order are the bank's, so it cannot be cancelled (`BANK_PIX`); money that went back is a refund.
- **An order marked paid by hand** (B-42e): cancelling a later payment of such an order cancels its top-up (or writes the partner's overpayment) and puts the «оплачено вручную» mark back if this payment had cleared it, with the same person and reason, from the journal entry that cleared it.

## A Pix the bank already refunded (rule 5)

The booking (`bookReceivedPix`, after S2) reads the bank's refunds on every delivery and reconcile run:

- a refund in state `DEVOLVIDO` that has no row yet → a `payment_refunds` row (`source` bank, `bank_refund_id`) and its minus line in the books, in the booking's transaction, plus the urgent message (S2);
- `EM_PROCESSAMENTO` stays only reported, as now; `NAO_REALIZADO` is nothing.

A Pix seen for the first time with a full refund is booked and refunded in one transaction: the order's received money does not change, so the order does not turn paid and `onOrderPaid` does not run. A partial refund leaves the order partly paid. Either way the order waits for the owner's action like any bank refund.

## Nightly books check (S4, #187)

S4 learns the refunds together with S1, on top of #187 once it is approved: each refund has exactly one live minus line of its amount; no live line names a cancelled payment or a cancelled refund; a payout's amount is the sum of its accruals and its withheld lines; a paid order's received money (not its confirmed payments) reaches its amount, or it carries the owner's mark; an undecided bank refund older than 7 days is listed.

## The PRs

Each is small, from main (or stacked where it needs another), reviewed by the B-42 reviewer against BACKEND, and merged only on the owner's word.

1. **S1a, cancel a mistaken payment (server):** the migration above, `reversePayment`, the inbox Pix moved back, unpaid shares removed when the order is no longer paid. Built; BACKEND §4.4 «Cancelling a payment recorded by mistake (S1a)». A payment of an order marked paid by hand is refused for now (`OVERRIDE_ORDER`) and comes with S1b, which brings the share rules it needs.
2. **S1b, refunds (server):** `recordRefund` (owner) and `decideRefund`, `receivedCents` used everywhere, the books' minus line, the three actions, shares on a refund, and cancelling payments of an order marked paid by hand (its mark put back, its top-up cancelled).
3. **S1c, overpayments (server):** the overpayment rows, withhold or waive, the payout's minus line.
4. **S1d, bank refunds (server, on #178):** refund rows from the bank's record, rule 5.
5. **S1e, screens:** «Отменить запись» on a payment, «Возврат» on a payment, the order's choice, the overpayments on Payouts and the partner card.
6. **S1f, books check (on #187):** the checks above.

## Open points for review

- The accountant confirms the minus-line format (rule 1). If the accountant wants a separate expense line instead, only the ledger row of a refund changes.
- Whether `await_payment` should lower the partner's commission at once and top it up when the money comes again. The design keeps it unchanged, because the order's amount does not change and the money is expected back; the owner can switch the decision to `close_order` or `reduce_amount` if it never comes.
