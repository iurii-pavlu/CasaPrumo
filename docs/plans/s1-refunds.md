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

- **Received** money of an order = its confirmed payments less their live refunds. Invariant 2 becomes: an order's money is its received money. Every place that sums confirmed payments today (the order's state, what is due, the Pix charge amount, the partner's commission base, the paid-order check of S4, the reporting views) reads received money instead, through one helper (`receivedOf`) and one SQL expression in the views.
- **Refund**: money that went back to the client from one payment. A payment can have several, together at most its amount. A refund typed by mistake is cancelled by the owner (`reversed_at`, like a payment) and then counts for nothing.
- **Cancelled payment** (`payments.status` = `reversed`): a record that should never have been made. It counts for nothing, as if it was never recorded, and its income row is removed from the books (`deleted_at`, the row stays for the journal). Today `reversed` is documented as «Pix devolução or chargeback» and nothing writes it; S1 gives it this meaning, and a bank refund becomes a refund row instead.

## Data (one migration, in S1a; S1c adds the overpayment tables)

- `payments`: `reversed_at`, `reversed_by` (the owner), `reversal_reason` (5–300 characters). Check: status `reversed` exactly when all three are set.
- New table `payment_refunds`:
  - `payment_id` (its own foreign key) and `order_id`, null while the payment is a Pix on no order («Pix без заказа»: sending a stray Pix back is an ordinary use). When `order_id` is set, a second foreign key to the payment's own `(id, order_id)` keeps it equal to the payment's order. When the owner matches the Pix to an order, its live refunds take that order in the same transaction, and the match compares the Pix's net amount (payment less live refunds) with what the order still owes. A Pix with live refunds cannot go back to the inbox (`HAS_REFUNDS`, as for a cancel); its cancelled refunds lose the order with it, journalled, so the foreign key never blocks the move.
  - `amount_cents` above 0; `refunded_at` (the bank's time, or the moment the owner gave the money back);
  - `source`: `bank` (a Pix devolução read from the bank's record) or `owner` (typed by the owner), with `method` for the owner's: cash, card, transfer, or `pix` for an ordinary Pix sent from the bank app (§ "One refund, two sources");
  - `bank_refund_id` (the devolução's id, unique for ever, only for `bank`);
  - `order_action`: `reduce_amount`, `await_payment`, `close_order` or `none` (nothing to decide on an order: a Pix on no order sent back, or money above the order's amount given back); null while a bank refund waits for the owner; `decided_by`, `decided_at` (the owner's refund is decided as it is recorded; the server sets `none` on a bank refund that needs no decision, with no person). A refund on no order is always `none`, except a cancelled one that followed its Pix to the inbox;
  - `reason` (the owner's, 5–300 characters; for `bank` set when the owner decides), `recorded_by`, `created_at`;
  - `reversed_at`, `reversed_by`, `reversal_reason`: the owner's cancel of a refund typed by mistake, all three or none. A bank refund is the bank's record and is never cancelled; one that should not be there is a question for the bank.
  - The sum of a payment's live refunds never exceeds the payment, and only a confirmed payment has live refunds: checked in the service under the payment's row lock, and by a deferred trigger, so no other writer can pass it.
- The order's money check of migration 0006 (`order_payment_state_check`, run at COMMIT) counts received money instead of confirmed payments, and a constraint trigger on `payment_refunds` runs it too. So a refund on a paid order without the order's new state is refused by the database, as the review found for a `reversed` payment (`docs/reviews/money-path-b.md`, S1). The service always decides the new state in the same transaction (§ "The order's action").
- Row security (B-11) on `payment_refunds`: read exactly as `payments` (the owner, the manager, the accountant, the server, and an installer for the orders it sees; a refund on no order only by those who see a payment on no order), because whoever sees an order's payments must see their refunds to get the amount due right; written by the owner and the server. The app role gets no DELETE, as for `payments` and `ledger_entries`. The manager and the installer can read the owner's `reason` and `reversal_reason` through the app role; no query or screen for them selects those columns.
- `partner_commissions.refund_id`: the refund an automatic correction was made for (§ "Shares"); null on every other row.
- `partner_commissions.cancelled_by_payment_id`: a commission row cancelled because its payment was cancelled (or because the order stopped being paid by it) names that payment; one cancelled by the owner names none. The top-up rules (B-42e) tell the two apart (§ "Top-ups"), and a re-accrual reuses the partner and rate of the accrual it replaces (§ "Shares").
- `ledger_entries`: `refund_id` (unique while live). A refund's row is type `income`, category `services` (or `measurementVisit` when its payment's row was), with a **negative** amount, on the São Paulo day of `refunded_at`: the amount check becomes «above 0, or below 0 for a row that names a refund». The P&L, the MEI ceiling and every income sum then net it by themselves. The Операции tab shows it as «Возврат клиенту» and locks it like a payment's row. No new ledger category, so no enum change. A cancelled refund's line is removed from the books, as a cancelled payment's.

## The order's action after a refund (rule 2)

The owner picks it when recording the refund, or later for a bank refund (the order shows «Возврат: решите, что с заказом»). A refund of money above the order's amount (received was above the final amount and stays at or above it) needs no action and is recorded as decided with `none`: «переплата клиенту возвращена». So is a refund of a Pix on no order.

**One rule for shares:** an order that is not paid keeps no unpaid shares, and they come back when it is paid again (`onOrderPaid`). This holds for a payment cancelled as a mistake (S1a), for `await_payment`, and for a bank refund the owner has not decided yet: a paid order whose received money falls below its amount waits for the refunded money as with `await_payment`, and its unpaid shares go at once. Paid shares become overpayments (§ "Overpayments").

| Action | Order | Installer pay | Partner commission | Margin |
| --- | --- | --- | --- | --- |
| **reduce_amount** | `final_amount_cents` − refund (never below what it still has received); stays paid if received ≥ the new amount, else waits for the rest | recomputed on the new amount (§ "Shares") | recomputed on the new received money (§ "Shares") | snapshot again in the same transaction |
| **await_payment** | back to `awaiting_payment` / `partially_paid`, `paid_at` cleared, the refund is due again; a new Pix QR comes from the next Finish or the owner's «Новый QR» | unpaid pay goes; comes back when paid again | unpaid commission goes; comes back when paid again | removed; snapshot again when paid |
| **close_order** | only when received money is 0 (a full refund): `lost` with the refusal reason the owner picks; the move to `lost` accepts it (`HAS_PAYMENTS` counts received money) | all of it goes | all of it goes | removed |
| **none** | no order (a stray Pix sent back), or received stays at or above the order's amount: nothing changes; the order's money check refuses `none` when the refund takes received money below the amount of a paid order | unchanged | unchanged | unchanged |

Before the owner confirms `close_order` or `reduce_amount`, the screen shows the installer's and the partner's amounts that go down, and how much of them is already paid. On an order still in `job_scheduled` (an advance), `await_payment` keeps the order as it is (the advance is gone, Finish asks for the whole amount), `reduce_amount` lowers the agreed amount, `close_order` closes it. The owner may change an `await_payment` decision to `reduce_amount` or `close_order` while the order still waits for the money (a client who never pays again); every other decision is final.

## Shares (rule 3)

- **Installer pay:** the target is what `accrueOrderPayouts` would accrue now (the new amount at the accrual's own pay model and share; 0 for a closed or unpaid order). An accrual whose payout is still `due` is lowered to it (or removed at 0), and the payout's amount with it, in the same transaction. Payout rows are locked in user-id order, as the accrual locks them. When the payout is already paid, nothing is changed: an overpayment is written (§ "Overpayments").
- **Partner commission, order no longer paid:** every accrued row of the order is cancelled with `cancelled_by_payment_id` set, top-ups and corrections before the accrual, except the owner's corrections of an accrual that is already paid: those stay, because the paid accrual stays and the correction still applies to it. When the accrual itself is unpaid, the owner's corrections go with it; the order's journal and the result list them, so the owner can enter them again on the new accrual. Paid rows stay as they are: an overpayment (§ "Overpayments").
- **Partner commission, re-accrual:** when the order is paid again and its accrual was cancelled with a payment (`cancelled_by_payment_id`), the new accrual takes that accrual's partner and rate if the new paid day is not later than the São Paulo day the cancelled accrual was made: the money's day did not move, so the terms of that day hold (the owner's decision of 22/12: terms on the day the money arrives). Otherwise (the money really came later) the terms of the new day apply, as for any accrual. When the order's latest accrual was cancelled by the owner (no `cancelled_by_payment_id`), nothing is accrued again and the order's journal says so: the owner's decision stands, as for a top-up. This also covers an accrual cancelled with a payment, accrued again, then cancelled by the owner.
- **Partner commission, amount lowered (`reduce_amount`):** one automatic correction row of `percentOf(min(new received, new final), rate) − percentOf(min(old received, old final), rate)` at the accrual's rate. It is the difference of the two targets, never «target minus what is live», so the owner's own corrections are kept. An automatic correction names its refund (`partner_commissions.refund_id`), which tells it from the owner's corrections in S4 and on the partner card; its reason is «возврат клиенту R$ X».
- Each change writes one journal entry on the order with before and after.

## Top-ups (B-42e) and cancelled payments

`topUpPartnerCommission` counts as handled the accrual and every earlier top-up, cancelled ones included, so a top-up the owner cancelled never comes back. A top-up cancelled because its payment was cancelled (`cancelled_by_payment_id`) is not counted, and the unique index on a top-up's `payment_id` covers only rows not cancelled with their payment. So after a payment and its top-up are cancelled, the right payment earns its top-up, and a Pix moved back to the inbox and matched again earns one too.

## Overpayments (S1c)

An overpayment row: person or partner, order, amount, why (the refund or the cancelled payment), status `open`, `withheld` or `waived`, who decided, when, reason. The owner sees open ones on Payouts and on the partner card.

- **Withhold:** installer: a row of `payout_adjustments` (payout, person, overpayment, amount below 0); the payout's amount is its accruals plus its adjustments. Partner: the existing correction (B-42d), naming the overpayment.
- **Waive:** with a reason; nothing else changes.
- **Amount:** what was paid for the share less what is owed for it now (its target, § "Shares"). For a partner, what was paid is the paid rows plus the owner's corrections that were kept (§ "Shares": paid R$ 45,00 and a kept correction of −R$ 10,00 make R$ 35,00, so the −10,00 is never taken twice and the withholding correction never goes below zero); a kept plus correction is taken back by the same formula, so nothing stays payable on an unpaid order. An amount at or below zero writes no overpayment.
- **Owed for a share:** nothing while the order is not paid; once paid, the installer's accrual at its own pay model and share, and the partner's rate of the money received (at most the amount) plus the owner's own live corrections (they stay his: paid R$ 45,00 and a kept −R$ 10,00, paid again on R$ 400,00, owe R$ 30,00, so R$ 5,00 is overpaid). Both what was paid and what is owed are read again from the rows each time.
- **Recomputed when the share's target changes:** when the order is paid again, or the owner changes `await_payment` to `reduce_amount`, the overpayment becomes paid less the new target. It is closed («заказ оплачен снова») only when that is zero or less; otherwise it is lowered and stays open for the rest. A withheld one is given back only in the part no longer owed, with a plus line on the person's next payout (or a plus correction for a partner), because nothing else would pay that part again. Journal entries for each.
- **Undoing a payout** (`undoInstallerPayout`, `undoPartnerPayout`) that holds shares of an order that is no longer paid: those shares do not become payable again; they are removed (installer) or cancelled (partner) as for an unpaid order, and the overpayment of that share is recomputed (closed when nothing paid is left). Undoing a payout that holds a withholding (a `payout_adjustments` row, or the partner's withholding correction) keeps it: the payout is due again with its line, so the overpayment stays withheld while the payout holds it, and goes back to `open` only in the part the payout can no longer hold (`releaseWithholdings`). A withholding that was given back meanwhile on another payout moves to where the give-back stands (a plus line on the undone payout, a minus line on the due payout holding the give-back); when that give-back was paid out already, or its payout holds too little now, the undo is refused (`GIVEN_BACK_PAID`, `GIVEN_BACK_SHORT`).

## Cancelling a payment recorded by mistake (rule 4)

- Owner only, a reason of 5–300 characters, the payment and amount the screen showed (else `STALE`). Refused for a payment that has live refunds (`HAS_REFUNDS`: the owner cancels the refund first).
- **Hand-recorded** (cash, card, transfer): the payment turns `reversed`, its income row is removed from the books, the order's state is computed again from received money. An order that is no longer paid loses `paid_at`; its shares go as above. An order that waits for its money and has an active Pix QR gets the QR withdrawn at the bank first (`closeActiveCharge`, as for a payment by hand), since the QR shows the old amount due; if the bank says it was paid meanwhile, or cannot confirm the withdrawal, nothing is written (`PIX_PAID`, `PIX_UNAVAILABLE`). The owner then records the right payment with «Оплата получена»; that runs `onOrderPaid` again when the order turns paid, and the accruals and commission come back on the right figures.
- **A Pix matched from the inbox to the wrong order** (`matchUnmatchedPix`): the money did arrive, so the payment is not cancelled but moved back to «Pix без заказа» (`unmatched_payments` restored, the order's state computed again as above); the owner matches it again.
- **A Pix booked from its own QR** (matched by txid): its amount, day and order are the bank's, so it cannot be cancelled (`BANK_PIX`); money that went back is a refund.
- **An order marked paid by hand** (B-42e), now or before its money was complete: refused in S1a (`OVERRIDE_ORDER`). In S1b cancelling a later payment of such an order cancels its top-up with the payment (or writes the partner's overpayment) and puts the «оплачено вручную» mark back if this payment had cleared it, with the same person and reason, from the journal entry that cleared it.

## A Pix the bank already refunded (rule 5)

The booking (`bookReceivedPix`, after S2) reads the bank's refunds on every delivery and reconcile run:

- a refund in state `DEVOLVIDO` that has no row yet → a `payment_refunds` row (`source` bank, `bank_refund_id`) and its minus line in the books, in the booking's transaction, plus the urgent message (S2);
- `EM_PROCESSAMENTO` stays only reported, as now; `NAO_REALIZADO` is nothing.

A Pix seen for the first time with a full refund is booked and refunded in one transaction: the order's received money does not change, so the order does not turn paid and `onOrderPaid` does not run. A partial refund leaves the order partly paid. Either way the order waits for the owner's action like any bank refund. A Pix on no order gets its refund too, with no order.

## One refund, two sources

- **The owner's refund of a payment** is for money given back by hand: cash, a card refund, a bank transfer, or an ordinary Pix sent from the bank app (`method` `pix`: common in Brazil, and not a devolução). A devolução made in the bank app is never typed: the bank's record books it by itself. The screen says so on every Pix payment.
- **A clash:** the bank reports a devolução that would take the payment's live refunds above its amount (the owner typed the same money as an ordinary refund, or typed a devolução by mistake). The booking never stops for it: the Pix stays booked, the devolução gets no row, the journal says why (`refund_reported`, `clash`), and the owner gets the urgent message «банк вернул R$ X по Pix …, а возвраты по этому платежу уже R$ Y: проверьте». The clash is kept as a pending row (payment, EndToEndId, the devolução's id and amount). The owner cancels the typed refund: `cancelRefund` then re-reads that Pix from the bank by its EndToEndId in the same request and books the devolução at once (the reconcile run lists only the last 24 hours, 7 days at most after a pause, and a clash is usually older), closing the pending row. If the bank does not answer, the pending row stays, the owner is told «банк не ответил, попробуем снова», and the Pix reconcile job re-reads pending clashes by their EndToEndId until one books (the nightly books check, S4, only reads and calls no bank). A partial devolução that fits is booked; if it is the same money as a typed refund, the owner sees two refunds on one payment and cancels the typed one.

## Late devoluções (S1d-3, before B-25b)

A devolução can be asked up to 90 days after its Pix, but the reconcile run lists only Pix received in the last 24 hours (7 days at most after a pause), S1d-2 reads again only Pix that already have a clash, and the webhook may not be called for a devolução (one bank's guide says only Pix with a txid are notified). The owner is told not to type a devolução made in the bank app, so one made ten days later would be in no book. **S1d-3:** a nightly job (`inter_pix_late_refunds`, 02:10) lists the Pix of the last 100 days, in windows of at most 7 days, and passes each known Pix with a refund through `bookPix` (a repeat books only its new refunds); a Pix the panel does not know stays the reconcile run's. The 90 days are UNVERIFIED. To check at the bank in B-25b (Inter's own documentation was not readable from here): who chooses a devolução's id and whether it is unique (S1d makes it unique per Pix either way), and whether a devolução sends a webhook.

The end-to-end money-path test (B-47) keeps its refund «в обработке» in S1d; before the final B-47 review it needs one `DEVOLVIDO` with its figures worked out by hand.

## Nightly books check (S4, #187; S1f)

S1f changes the checks of #187 so that refunds pass and are checked, on top of #187 once it is approved. **No PR that writes refunds (S1b, S1d) merges into a database that runs #187 before S1f is in**, or every refund would show as a difference every night.

- **payment_income:** a live income row that names a refund (negative, order set or a Pix on no order, no payment) is not «income without its payment»; each live refund has exactly one live minus line of its amount on its São Paulo day; no live line names a cancelled payment or a cancelled refund.
- **payout_accruals:** a payout's amount is the sum of its accruals and its adjustments.
- **order_paid:** a paid order's received money (not its confirmed payments) reaches its amount, or it carries the owner's mark.
- **commission_amount:** the accrual's base is compared with the order's received money at the accrual; an order with an open or waived partner overpayment is listed once as an overpayment, not as a difference every night; automatic corrections (with `refund_id`) count with the accrual. Top-ups count as `topUpPartnerCommission` counts them: every top-up of the order, the owner's cancelled ones included, but not those cancelled with their payment (`cancelled_by_payment_id`), which #187 counts today and would show as false differences.
- **new:** an undecided bank refund older than 7 days, a bank refund waiting as a clash for 7 days (S1d), and an open overpayment older than 30 days, are listed.

## The PRs

Each is small, from main (or stacked where it needs another), reviewed by the B-42 reviewer against BACKEND, and merged only on the owner's word.

1. **S1a, cancel a mistaken payment (server):** the migration above, `reversePayment`, the inbox Pix moved back, unpaid shares removed when the order is no longer paid (the corrections rule and the re-accrual rule of § "Shares"), the active QR withdrawn. A payment of an order marked paid by hand is refused for now (`OVERRIDE_ORDER`).
2. **S1b, refunds (server):** `recordRefund` (owner), `decideRefund`, `cancelRefund`, `receivedOf` used everywhere, the books' minus line, the three actions, shares on a refund, the matched Pix's net amount, cancelling payments of an order marked paid by hand (its mark put back, its top-up cancelled with the payment).
3. **S1c, overpayments (server):** the overpayment rows, withhold or waive, closed or given back when the order is paid again, payout undo of an unpaid order's shares. Then S1c-4: a discount or a close of an order whose shares are paid out (refused with `PAID_SHARES` before) turns the paid-out part into an overpayment; it lands before S1e-2 offers either action on such an order.
4. **S1d, bank refunds (server, on #178):** refund rows from the bank's record, rule 5, the clash of § "One refund, two sources" with its pending rows (a small table in S1d's migration) and the re-read by EndToEndId in `cancelRefund`. In two PRs: **S1d-1** books the refunds, rule 5 and the clash with its pending rows (BACKEND §4.4 «Refunds from the bank's record»); **S1d-2** re-reads the Pix by its EndToEndId in `cancelRefund`, closing the pending row, and has the reconcile job retry the pending clashes. **S1d-3** reads late devoluções (§ "Late devoluções").
5. **S1e, screens:** «Отменить запись» on a payment, «Возврат» on a payment, the order's choice with the shares that go down, the overpayments on Payouts and the partner card. In parts: **S1e-1** the payment and refund drawers; **S1e-2a** the order's four choices in «Возврат» (wait, lower the amount, close, nothing), final and warned; **S1e-2b** before the owner confirms «уменьшить сумму» or «закрыть заказ», each installer's and the partner's amount now, after and already paid, from the server's own calculation (a preview of `reduceOrderAmount` / `unpayOrder`, not a second formula on the screen), the later decision on a waiting refund (S1e-2e: «Изменить решение» on the refund's minus line, with the new amount the owner saw checked by `decideRefund`), the overpayments with withhold and waive on Payouts and the partner card, and the payout adjustments with their reasons (S1e-2f: Payouts and the adjustments; the partner card after it); **S1e-2c** the answers to a bank refund that did not fit (S1d-5).
6. **S1f, books check (on #187):** the checks above. Merges before or with S1b.
7. **S1b-3, orders marked paid by hand (server; before the real bank, B-25b):** payments, refunds and bank refunds of an order whose «оплачено вручную» mark is set, or was cleared earlier when its money came in full (all `OVERRIDE_ORDER` until then): the mark put back, its top-up cancelled with the payment, an undecided bank refund on such an order decidable, so the nightly `refund_undecided` line can be cleared. Then the net match of a partly refunded inbox Pix (S1b-4).

## For the accountant

- The format of the minus line (rule 1). If the accountant wants a separate expense line instead, only the ledger row of a refund changes.
- A refund in January of a sale made in December: the minus line is on the January day (São Paulo day of the refund), so December's revenue stays and January's goes down. Is that right for the MEI year and the DAS?
