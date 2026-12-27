/**
 * The nightly books check (S4 of the money-path review, B-47; job `books_check`,
 * BACKEND §5). The services always write a payment with its income, a payout
 * with its expense and a commission with its payout's expense, and the
 * full-path test proves it (`tests/integration/payments/money-path.test.ts`).
 * The database does not force all of it, so every night the same comparisons
 * run on the real books:
 *
 * 1. `payment_income`: each confirmed payment is income exactly once (same
 *    amount, method, order and São Paulo day); no live income row names a
 *    payment that is not confirmed, and no order's income lacks its payment
 *    (order income is never typed by hand, §4.10; other income may be). S1f:
 *    each live refund is a minus income line exactly once (its amount below
 *    zero, its order, its method when the owner typed it, the São Paulo day
 *    it went back), such a line is not order income without its payment, and
 *    no live line names a cancelled refund or a refund of a payment that is
 *    no longer confirmed.
 * 2. `payout_accruals`: each installer payout is the sum of its accruals and its adjustments (S1c-2: an overpayment withheld or given back).
 * 3. `payout_expense`: each paid payout has exactly one live expense of its amount.
 * 4. `commission_expense`: each expense that paid partner commissions is the
 *    sum of the commissions it paid, and is live.
 * 5. `order_paid`: each paid order received at least its amount (confirmed
 *    payments less their live refunds, S1), or carries the owner's override.
 * 6. `orphan_expense`: each live expense in the category `payouts` belongs to
 *    a paid installer payout or to paid partner commissions (that category is
 *    never typed by hand).
 * 7. `commission_amount`, before the owner pays it: each live accrual is its
 *    rate of its base, rounded once (half away from zero, as `percentOf`),
 *    and its base is at most the money the order had received when it was
 *    accrued, or holds now, whichever is more (capped at its amount unless a
 *    live «Уменьшить сумму» refund lowered it since; S1f: a
 *    later refund does not make an old accrual wrong, and a paid accrual whose
 *    payment was cancelled and typed again is clean once the order is paid); and each order with a live accrual carries, in
 *    accrual, top-ups (B-42e) and the automatic corrections made for a
 *    refund (S1b, `refund_id`), exactly its rate of the money it has
 *    received now, so a lost or wrong top-up shows. Top-ups count as
 *    `topUpPartnerCommission` counts them: the owner's cancelled ones
 *    included, those cancelled with their payment (S1a) not. The owner's own
 *    corrections (B-42d) are his and are not compared. A wrong accrual shows
 *    twice: the row and its order's total.
 * 8. `commission_missing`: each paid order of a partner's client has its
 *    accrual (S1f: not one cancelled with its payment; the owner's cancel
 *    still counts), or the journal says why it earned nothing (the paying
 *    transaction always does one or the other). Partner status has no
 *    history, so the check reads that journal entry instead of asking whether
 *    the partner was active on the day. An order paid before its client was
 *    linked to the partner (the link's journal entry is later) owed nothing and
 *    is skipped. Orders paid before commissions existed (B-42) show here; there
 *    are none on the live books.
 * 9. `refund_undecided` (S1f): a refund the bank reported (S1d) that the
 *    owner has not decided for 7 days (no order action yet; the server's own
 *    `none` on a refund with nothing to decide counts as decided).
 * 10. `overpayment_open` (S1c): pay or commission paid out for an order that
 *    no longer owes it (`overpayments`) that the owner has not decided for 30
 *    days. A partner's share with such a row (open, withheld or waived) on an
 *    order no longer paid is the owner's to settle, so `commission_amount`
 *    leaves that order's total out; on a paid order the total must be its rate
 *    of the money plus what is still overpaid.
 * 11. `refund_clash` (S1d): a bank refund that did not fit its payment and
 *    still waits 7 days after it was seen (`payment_refund_clashes`): the
 *    owner was told once, at once; this tells again.
 *
 * It reads only and writes nothing but the result's journal line; it never
 * corrects anything, because a difference is for the owner to look at.
 */
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/server/audit/types";
import { receivedSql } from "@/server/payments/received";

export type BooksCheckKind =
  | "payment_income"
  | "payout_accruals"
  | "payout_expense"
  | "commission_expense"
  | "order_paid"
  | "orphan_expense"
  | "commission_amount"
  | "commission_missing"
  | "refund_undecided"
  | "overpayment_open"
  | "refund_clash";

export interface BooksIssue {
  kind: BooksCheckKind;
  /** The row the difference is about (payment, payout, ledger row, commission or order). */
  id: string;
}

export interface BooksCheck {
  ok: boolean;
  /** The first 50 differences (`BOOKS_ISSUES_LISTED`). */
  issues: BooksIssue[];
  /** How many differences of each kind, all of them, not only the listed ones. */
  byKind: Partial<Record<BooksCheckKind, number>>;
  /** How many rows each check looked at. */
  counted: Record<
    "payments" | "refunds" | "payouts" | "commissionExpenses" | "commissions" | "paidOrders",
    number
  >;
}

/** At most this many differences are listed; the count is always exact. */
export const BOOKS_ISSUES_LISTED = 50;

/** The order `o`'s received money now: confirmed payments less their live refunds (S1). */
const receivedNow = receivedSql(sql`o.id`);

const rowsOf = async <T>(db: DbExecutor, query: ReturnType<typeof sql>) =>
  (await db.execute(query)).rows as T[];

export async function checkBooks(db: DbExecutor): Promise<BooksCheck & { total: number }> {
  const ids = async (kind: BooksCheckKind, query: ReturnType<typeof sql>) =>
    (await rowsOf<{ id: string }>(db, query)).map((r) => ({ kind, id: String(r.id) }));

  const issues: BooksIssue[] = [
    ...(await ids(
      "payment_income",
      sql`select p.id from payments p
            left join ledger_entries l on l.payment_id = p.id and l.deleted_at is null and l.type = 'income'
              and l.amount_cents = p.amount_cents and l.method = p.method
              and l.order_id is not distinct from p.order_id
              and l.date = (p.paid_at at time zone 'America/Sao_Paulo')::date
           where p.status = 'confirmed'
           group by p.id having count(l.id) <> 1
          union all
          select l.id from ledger_entries l left join payments p on p.id = l.payment_id
           where l.type = 'income' and l.deleted_at is null
             and ((l.payment_id is not null and (p.id is null or p.status <> 'confirmed'))
               or (l.payment_id is null and l.refund_id is null and l.order_id is not null))
          union all
          select r.id from payment_refunds r
            join payments p on p.id = r.payment_id and p.status = 'confirmed'
            left join ledger_entries l on l.refund_id = r.id and l.deleted_at is null and l.type = 'income'
              and l.payment_id is null and l.amount_cents = -r.amount_cents
              and l.order_id is not distinct from r.order_id
              and (r.method is null or l.method = r.method)
              and l.date = (r.refunded_at at time zone 'America/Sao_Paulo')::date
           where r.reversed_at is null
           group by r.id having count(l.id) <> 1
          union all
          select l.id from ledger_entries l
            join payment_refunds r on r.id = l.refund_id
            join payments p on p.id = r.payment_id
           where l.deleted_at is null and (r.reversed_at is not null or p.status <> 'confirmed')`,
    )),
    ...(await ids(
      "payout_accruals",
      sql`select po.id from payouts po left join payout_accruals a on a.payout_id = po.id
           group by po.id, po.amount_cents
          having coalesce(sum(a.amount_cents), 0)
                 -- S1c-2: an overpayment withheld (below 0) or given back (above 0)
                 + (select coalesce(sum(j.amount_cents), 0) from payout_adjustments j where j.payout_id = po.id)
                 <> po.amount_cents`,
    )),
    ...(await ids(
      "payout_expense",
      sql`select po.id from payouts po
            left join ledger_entries l on l.payout_id = po.id and l.deleted_at is null and l.type = 'expense'
              and l.amount_cents = po.amount_cents
           where po.status = 'paid'
           group by po.id having count(l.id) <> 1`,
    )),
    ...(await ids(
      "commission_expense",
      sql`select l.id from partner_commissions c join ledger_entries l on l.id = c.ledger_entry_id
           where c.status = 'paid'
           group by l.id, l.amount_cents, l.deleted_at, l.type
          having l.deleted_at is not null or l.type <> 'expense' or sum(c.amount_cents) <> l.amount_cents`,
    )),
    ...(await ids(
      "order_paid",
      sql`select o.id from orders o
           where o.status = 'paid' and o.deleted_at is null and o.paid_override_by is null
             and ${receivedNow} < o.final_amount_cents`,
    )),
    ...(await ids(
      "orphan_expense",
      sql`select l.id from ledger_entries l left join payouts po on po.id = l.payout_id
           where l.type = 'expense' and l.category = 'payouts' and l.deleted_at is null
             and (po.id is null or po.status <> 'paid')
             and not exists (select 1 from partner_commissions c
                              where c.ledger_entry_id = l.id and c.status = 'paid')`,
    )),
    ...(await ids(
      "commission_amount",
      sql`with received as (
            select o.id, o.status, least(${receivedNow}, coalesce(o.final_amount_cents, 0)) as base,
                   -- the owner's own live corrections, on both sides: owed never goes below 0
                   (select coalesce(sum(k.amount_cents), 0) from partner_commissions k
                     where k.order_id = o.id and k.kind = 'correction' and k.refund_id is null
                       and k.overpayment_id is null and k.status <> 'cancelled') as own
              from orders o
             where exists (select 1 from partner_commissions c where c.order_id = o.id))
          select c.id from partner_commissions c join orders o on o.id = c.order_id
           where c.kind = 'accrual' and c.status <> 'cancelled'
             and (c.amount_cents <> round(c.base_cents::numeric * c.rate_bp / 10000)
               -- the money it had received when it was accrued (a later refund does not make it
               -- wrong): payments and refunds as they stood then, also those cancelled since; or
               -- the money it holds now (a paid accrual whose payment was cancelled as a mistake and
               -- recorded again, or a Pix moved back to the inbox, leaves no trace at the accrual)
               or c.base_cents > greatest(${receivedNow},
                    (select coalesce(sum(p.amount_cents), 0) from payments p
                      where p.order_id = o.id and p.created_at <= c.created_at
                        and (p.status = 'confirmed' or p.reversed_at > c.created_at))
                    - (select coalesce(sum(rf.amount_cents), 0) from payment_refunds rf
                        where rf.order_id = o.id and rf.created_at <= c.created_at
                          and (rf.reversed_at is null or rf.reversed_at > c.created_at)))
               -- capped at the order's amount, unless a live refund lowered that amount since (S1b-2b;
               -- its correction may round to nothing, so the refund itself is read, not the correction),
               -- or the order was paid again on a lower one after the accrual was paid out (S1c, the
               -- partner's overpayment row)
               or (c.base_cents > coalesce(o.final_amount_cents, 0)
                   and not exists (select 1 from payment_refunds k
                                    where k.order_id = o.id and k.order_action = 'reduce_amount'
                                      and k.reversed_at is null)
                   and not exists (select 1 from overpayments op
                                    where op.order_id = o.id and op.kind = 'partner')))
          union all
          select r.id from received r
            join partner_commissions a on a.order_id = r.id and a.kind = 'accrual' and a.status <> 'cancelled'
           -- An order no longer paid with a partner's overpayment is the owner's to settle; a paid one
           -- carries its rate of the money plus what is still overpaid (open, withheld or waived).
           where (r.status = 'paid'
                  or not exists (select 1 from overpayments op
                                  where op.order_id = r.id and op.kind = 'partner' and op.status <> 'closed'))
             and (select coalesce(sum(c.amount_cents), 0) from partner_commissions c
                   where c.order_id = r.id
                     and ((c.kind = 'top_up' and c.cancelled_by_payment_id is null)
                       or (c.kind = 'accrual' and c.status <> 'cancelled')
                       or (c.kind = 'correction' and c.refund_id is not null and c.status <> 'cancelled')))
                 + r.own
                 <> greatest(0, round(r.base::numeric * a.rate_bp / 10000) + r.own)
                    + case when r.status = 'paid'
                           then (select coalesce(sum(op.amount_cents), 0) from overpayments op
                                  where op.order_id = r.id and op.kind = 'partner' and op.status <> 'closed')
                           else 0 end`,
    )),
    ...(await ids(
      "commission_missing",
      sql`select o.id from orders o
            join clients cl on cl.id = o.client_id
            join partners pa on pa.id = cl.partner_id and pa.deleted_at is null
           where o.status = 'paid' and o.deleted_at is null
             -- an accrual cancelled with its payment (S1) no longer counts: the order paid again owes a new one
             and not exists (select 1 from partner_commissions c where c.order_id = o.id and c.kind = 'accrual'
                                and c.cancelled_by_payment_id is null)
             and not exists (select 1 from audit_events e
                              where e.entity_type = 'order' and e.entity_id = o.id::text
                                and e.section = 'partners' and e.diff -> 'after' ? 'reason')
             -- The client got its partner only after the order was paid (setClientPartner): no
             -- partner then, so nothing was owed and nothing was journalled on the order.
             and not exists (select 1 from audit_events e
                              where e.entity_type = 'client' and e.entity_id = cl.id::text
                                and e.section = 'partners' and e.occurred_at > o.paid_at
                                and e.diff -> 'partnerId' ->> 'before' is null
                                and e.diff -> 'partnerId' ->> 'after' is not null)`,
    )),
    ...(await ids(
      "refund_undecided",
      sql`select r.id from payment_refunds r
           where r.source = 'bank' and r.order_action is null and r.reversed_at is null
             and r.refunded_at < now() - interval '7 days'`,
    )),
    ...(await ids(
      "overpayment_open",
      sql`select o.id from overpayments o
           where o.status = 'open' and o.created_at < now() - interval '30 days'`,
    )),
    ...(await ids(
      "refund_clash",
      sql`select c.id from payment_refund_clashes c
           where c.resolved_at is null and c.detected_at < now() - interval '7 days'`,
    )),
  ];

  const [counts] = await rowsOf<Record<string, string>>(
    db,
    sql`select
          (select count(*) from payments where status = 'confirmed') as payments,
          (select count(*) from payment_refunds where reversed_at is null) as refunds,
          (select count(*) from payouts) as payouts,
          (select count(distinct ledger_entry_id) from partner_commissions where status = 'paid') as commission_expenses,
          (select count(*) from partner_commissions where status <> 'cancelled') as commissions,
          (select count(*) from orders where status = 'paid' and deleted_at is null) as paid_orders`,
  );
  return {
    ok: issues.length === 0,
    total: issues.length,
    issues: issues.slice(0, BOOKS_ISSUES_LISTED),
    byKind: issues.reduce<Partial<Record<BooksCheckKind, number>>>(
      (acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] ?? 0) + 1 }),
      {},
    ),
    counted: {
      payments: Number(counts?.payments ?? 0),
      refunds: Number(counts?.refunds ?? 0),
      payouts: Number(counts?.payouts ?? 0),
      commissionExpenses: Number(counts?.commission_expenses ?? 0),
      commissions: Number(counts?.commissions ?? 0),
      paidOrders: Number(counts?.paid_orders ?? 0),
    },
  };
}

const kindRu: Record<BooksCheckKind, string> = {
  payment_income: "платёж без своего дохода",
  payout_accruals: "выплата мастеру не равна начислениям",
  payout_expense: "выплата мастеру без расхода",
  commission_expense: "комиссии партнёру не равны расходу",
  order_paid: "оплаченный заказ без денег",
  orphan_expense: "расход на выплату без самой выплаты",
  commission_amount: "комиссия партнёру не равна ставке от полученных денег",
  commission_missing: "заказ партнёра оплачен, а комиссии нет и причины в журнале нет",
  refund_undecided: "банк вернул деньги клиенту, а решения по заказу нет 7 дней",
  overpayment_open: "переплата мастеру или партнёру ждёт решения 30 дней",
  refund_clash: "возврат банка не сходится с возвратами платежа и ждёт проверки 7 дней",
};

/** The journal line: what was checked, or how many differences of each kind. */
export function booksSummaryRu(check: BooksCheck & { total: number }): string {
  const c = check.counted;
  const scope = `${c.payments} платежей, ${c.refunds} возвратов, ${c.payouts} выплат мастерам, ${c.commissionExpenses} выплат партнёрам, ${c.commissions} комиссий, ${c.paidOrders} оплаченных заказов`;
  if (check.ok) return `Сверка книг: всё сходится (${scope})`;
  const parts = (Object.entries(check.byKind) as [BooksCheckKind, number][]).map(
    ([k, n]) => `${kindRu[k]}: ${n}`,
  );
  const more =
    check.total > check.issues.length ? `; в журнале названы первые ${check.issues.length} записей` : "";
  return `Сверка книг: расхождений ${check.total} (${parts.join("; ")}${more}). Проверено: ${scope}`;
}

/** The owner's alert, in both languages; it names how many, never amounts or people. */
export function booksAlertTexts(total: number): Record<"ru" | "pt-BR", string> {
  return {
    ru: `Casa Prumo: ночная сверка книг нашла расхождений: ${total}. Деньги в панели могут не совпадать с платежами и выплатами. Откройте журнал действий (раздел «Финансы»), там видно, какие записи.`,
    "pt-BR": `Casa Prumo: a conferência noturna das contas encontrou ${total} divergência(s). O dinheiro no painel pode não bater com os pagamentos e repasses. Abra o registro de atividades (seção «Finanças») para ver quais registros.`,
  };
}
