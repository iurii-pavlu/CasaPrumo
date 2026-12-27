/**
 * Finance from PostgreSQL (B-06b): the ledger, payouts, pay models, the
 * unmatched Pix inbox and the accountant package months, in the shapes the
 * Phase A Finance tabs read (`FinanceData`). Orders, clients and people come
 * from the Orders repository, so every section names them the same way.
 */
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ServiceKind as ClientServiceKind } from "@/demo/clients";
import type { ChannelId } from "@/demo/marketing";
import type {
  AccountantPackage,
  LedgerEntry,
  LedgerMethod,
  PayModel,
  Payout,
  PayoutAdjustment,
  ServiceKind,
  UnmatchedPix,
} from "@/demo/finance";
import type { FinanceData, Overpayment } from "@/features/finance/data";
import { messages } from "@/i18n/messages";
import type { DbExecutor } from "@/server/audit/types";
import { receivedSql } from "@/server/payments/received";
import { unaccruedOrders } from "@/server/payouts/payouts";
import { loadFinanceCalendar } from "./finance-calendar";
import { loadOrdersData } from "./orders";
import { citySlugs, localDate, localInstant, orderNumber, typed } from "./shared";

type DbMethod = (typeof schema.paymentMethod.enumValues)[number];
type DbLeadSource = (typeof schema.leadSource.enumValues)[number];

/**
 * The screens' payment method. The demo's «boleto» has no database value and
 * the seed writes it as null, so null reads back as «boleto».
 */
export function ledgerMethod(method: DbMethod | null): LedgerMethod {
  return method ?? "boleto";
}

/** Marketing channel of the P&L breakdown, from the source of the order's lead. */
export function channelOf(source: DbLeadSource | null): ChannelId | undefined {
  switch (source) {
    case "ig_ads":
      return "meta";
    case "google_ads":
      return "googleAds";
    case "google_maps":
      return "googleMaps";
    case "referral":
      return "referrals";
    case "partner":
      return "partnersB2b";
    default:
      return undefined;
  }
}

/** Service line of the P&L breakdown: a measurement visit, else the order's first service kind. */
export function serviceOf(
  category: LedgerEntry["category"],
  kinds: readonly ClientServiceKind[] | undefined,
): ServiceKind | undefined {
  if (category === "measurementVisit") return "measurementVisit";
  const kind = kinds?.[0];
  return kind === "tv" ? "tvMount" : kind;
}

/** "2026-11" of an ISO date. */
const monthOf = (date: string) => date.slice(0, 7);

/** Pay models of everyone, oldest first (Finance → Payouts, Team → person card). */
export async function loadPayModels(db: DbExecutor): Promise<PayModel[]> {
  const rows = await db
    .select()
    .from(schema.payModels)
    .orderBy(asc(schema.payModels.effectiveFrom), asc(schema.payModels.createdAt));
  return rows.map((m) => {
    const share = (m.params as { share_bp?: unknown } | null)?.share_bp;
    return {
      personId: m.userId,
      type: m.type,
      effectiveFrom: m.effectiveFrom,
      ...(m.type === "pct_of_job" && typeof share === "number" && { shareBp: share }),
    };
  });
}

/**
 * A row's description and the owner's note. A row typed without a note keeps
 * the category's Russian name (B-27, `description` is NOT NULL): it is shown
 * as the category's name in each language, and its note is empty.
 */
function describe(description: string, category: string): Pick<LedgerEntry, "description" | "note"> {
  const ru = (messages.ru.finance.categories as Record<string, string>)[category];
  const pt = (messages["pt-BR"].finance.categories as Record<string, string>)[category];
  if (ru && pt && description === ru) return { description: { ru, "pt-BR": pt }, note: "" };
  return { description: typed(description), note: description };
}

/** Ids from the database (uuids) as one `uuid[]` parameter, not one parameter each. */
const uuidArray = (ids: readonly string[]) => `{${ids.join(",")}}`;

/**
 * S1e, the owner only: what «Возврат», «Отменить запись» and «Отменить возврат»
 * need on the rows that a payment or a refund booked. The server checks it all
 * again when the owner saves.
 */
async function addMoneyActions(
  db: DbExecutor,
  ledger: LedgerEntry[],
  rows: readonly { entry: typeof schema.ledgerEntries.$inferSelect }[],
): Promise<void> {
  const paymentIds = rows.flatMap(({ entry }) =>
    entry.paymentId && entry.type === "income" ? [entry.paymentId] : [],
  );
  const refundIds = rows.flatMap(({ entry }) => (entry.refundId ? [entry.refundId] : []));
  const payments = new Map<string, NonNullable<LedgerEntry["payment"]>>();
  if (paymentIds.length > 0) {
    // `pay`, not `p`: the received-money subquery names its own `p`.
    const found = await db.execute<{
      id: string;
      amount_cents: string;
      paid_at: Date | string;
      order_id: string | null;
      method: string;
      pix_charge_id: string | null;
      refunded: string;
      final_amount_cents: string | null;
      received: string | null;
      bank_refunded: string;
      final_refunds: string;
    }>(sql`select pay.id, pay.amount_cents, pay.paid_at, pay.order_id, pay.method, pay.pix_charge_id,
                  (select coalesce(sum(r.amount_cents), 0) from payment_refunds r
                    where r.payment_id = pay.id and r.reversed_at is null) as refunded,
                  (select coalesce(sum(r.amount_cents), 0) from payment_refunds r
                    where r.payment_id = pay.id and r.reversed_at is null and r.source = 'bank') as bank_refunded,
                  -- A refund the owner cannot cancel (the bank's, or a discount or a close): the same
                  -- rule as the refund line's «Отменить возврат».
                  (select count(*) from payment_refunds r
                    where r.payment_id = pay.id and r.reversed_at is null
                      and not (r.source = 'owner' and r.order_action in ('await_payment', 'none'))) as final_refunds,
                  o.final_amount_cents,
                  case when pay.order_id is null then null else ${receivedSql(sql`pay.order_id`)} end as received
             from payments pay left join orders o on o.id = pay.order_id
            where pay.status = 'confirmed' and pay.id = any(${uuidArray(paymentIds)}::uuid[])`);
    for (const p of found.rows) {
      const amountCents = Number(p.amount_cents);
      const refunded = Number(p.refunded);
      const onOrder = p.order_id !== null;
      payments.set(p.id, {
        id: p.id,
        amountCents,
        refundableCents: amountCents - refunded,
        paidOn: localDate(new Date(p.paid_at)),
        onOrder,
        surplusCents:
          onOrder && p.final_amount_cents !== null
            ? Math.max(0, Number(p.received) - Number(p.final_amount_cents))
            : null,
        orderReceivedCents: onOrder && p.received !== null ? Number(p.received) : null,
        orderFinalCents: onOrder && p.final_amount_cents !== null ? Number(p.final_amount_cents) : null,
        // A Pix from its own QR is the bank's record; a Pix still in the inbox has no order.
        reversible: onOrder && refunded === 0 && (p.method !== "pix" || p.pix_charge_id === null),
        reverseBlockedBy: !onOrder
          ? "no_order"
          : p.method === "pix" && p.pix_charge_id !== null
            ? "bank_pix"
            : refunded > 0
              ? Number(p.final_refunds) > 0
                ? "refund_final"
                : "has_refunds"
              : null,
        bankRefundedCents: Number(p.bank_refunded),
      });
    }
  }
  const refunds = new Map<string, NonNullable<LedgerEntry["refund"]>>();
  if (refundIds.length > 0) {
    const found = await db.execute<{
      id: string;
      amount_cents: string;
      source: string;
      order_action: string | null;
      on_order: boolean;
      order_status: string | null;
      order_number: number | null;
      final_amount_cents: string | null;
      received: string | null;
    }>(sql`select r.id, r.amount_cents, r.source, r.order_action, p.order_id is not null as on_order,
                  o.status as order_status, o.number as order_number, o.final_amount_cents,
                  case when p.order_id is null then null else ${receivedSql(sql`o.id`)} end as received
             from payment_refunds r join payments p on p.id = r.payment_id
             left join orders o on o.id = p.order_id
            where r.reversed_at is null and r.id = any(${uuidArray(refundIds)}::uuid[])`);
    for (const r of found.rows)
      refunds.set(r.id, {
        id: r.id,
        amountCents: Number(r.amount_cents),
        cancellable:
          r.source === "owner" && (r.order_action === "await_payment" || r.order_action === "none"),
        onOrder: r.on_order,
        // S1e-2e: «ждать доплату», or a bank refund not decided yet, on an order that still waits for
        // its money can be decided again (`decideRefund` checks it all under its locks).
        decision:
          r.on_order &&
          r.order_number !== null &&
          r.final_amount_cents !== null &&
          ((["job_scheduled", "awaiting_payment", "partially_paid"].includes(r.order_status ?? "") &&
            (r.order_action === "await_payment" || (r.source === "bank" && r.order_action === null))) ||
            (r.order_status === "paid" && r.source === "bank" && r.order_action === null))
            ? {
                current: r.order_action === "await_payment" ? ("await_payment" as const) : null,
                paidAgain: r.order_status === "paid",
                orderStatus: r.order_status as
                  "job_scheduled" | "awaiting_payment" | "partially_paid" | "paid",
                orderNumber: orderNumber(r.order_number),
                orderReceivedCents: Number(r.received),
                orderFinalCents: Number(r.final_amount_cents),
              }
            : null,
      });
  }
  rows.forEach(({ entry }, i) => {
    const payment = entry.paymentId && entry.type === "income" ? payments.get(entry.paymentId) : undefined;
    if (payment) ledger[i] = { ...ledger[i]!, payment };
    const refund = entry.refundId ? refunds.get(entry.refundId) : undefined;
    if (refund) ledger[i] = { ...ledger[i]!, refund };
  });
}

export async function loadFinanceData(
  db: DbExecutor,
  now: Date = new Date(),
  options: { payments?: boolean } = {},
): Promise<FinanceData> {
  // One query at a time: inside a transaction the queries share one connection.
  const ordersData = await loadOrdersData(db, { payments: options.payments === true });
  const cities = await citySlugs(db);

  const ledgerRows = await db
    .select({
      entry: schema.ledgerEntries,
      number: schema.orders.number,
      orderCity: schema.orders.cityId,
      leadSource: schema.leads.source,
    })
    .from(schema.ledgerEntries)
    .leftJoin(schema.orders, eq(schema.orders.id, schema.ledgerEntries.orderId))
    .leftJoin(schema.leads, eq(schema.leads.id, schema.orders.leadId))
    .where(isNull(schema.ledgerEntries.deletedAt))
    .orderBy(asc(schema.ledgerEntries.date), asc(schema.ledgerEntries.createdAt));

  const ledger: LedgerEntry[] = ledgerRows.map(({ entry, number, orderCity, leadSource }) => {
    const order = number === null ? undefined : orderNumber(number);
    const city = entry.cityId ?? orderCity;
    const cityId = city ? cities.get(city) : undefined;
    const channel = channelOf(leadSource);
    const service = order ? serviceOf(entry.category, ordersData.orderServices[order]) : undefined;
    return {
      id: entry.id,
      date: entry.date,
      type: entry.type,
      category: entry.category as LedgerEntry["category"],
      amountCents: entry.amountCents,
      method: ledgerMethod(entry.method),
      ...describe(entry.description, entry.category),
      ...(order && { orderNumber: order }),
      receipt: entry.attachmentId !== null,
      ...(cityId && { cityId }),
      ...(channel && { channel }),
      ...(entry.personId && { personId: entry.personId }),
      ...(service && { service }),
      // A refund's minus line (S1) is locked like its payment's row.
      ...(entry.paymentId || entry.refundId
        ? { linked: "payment" as const }
        : entry.payoutId
          ? { linked: "payout" as const }
          : {}),
      version: entry.updatedAt.toISOString(),
    };
  });

  if (options.payments === true) await addMoneyActions(db, ledger, ledgerRows);

  const payModels = await loadPayModels(db);

  // Jobs finished in a payout's period count towards it, as in the installer app.
  const finishedRows = await db
    .select({ installerId: schema.jobs.installerId, finishedAt: schema.jobs.finishedAt })
    .from(schema.jobs)
    .where(and(isNull(schema.jobs.deletedAt), isNotNull(schema.jobs.finishedAt)));
  const payoutRows = await db
    .select()
    .from(schema.payouts)
    .orderBy(asc(schema.payouts.periodStart), asc(schema.payouts.dueOn));
  // The day the money left is the date of the payout's expense (B-47 review), not when it was
  // recorded (`payouts.paid_at`); a payout paid before saved payouts (B-47 B2) has no expense.
  const payoutExpenseRows = await db
    .select({ payoutId: schema.ledgerEntries.payoutId, date: schema.ledgerEntries.date })
    .from(schema.ledgerEntries)
    .where(and(isNotNull(schema.ledgerEntries.payoutId), isNull(schema.ledgerEntries.deletedAt)));
  const paidOnOf = new Map(payoutExpenseRows.map((r) => [r.payoutId!, r.date]));
  // S1e-2f: an overpayment withheld from a payout, or given back on it, with the owner's reason.
  const adjustmentRows = await db
    .select({
      id: schema.payoutAdjustments.id,
      payoutId: schema.payoutAdjustments.payoutId,
      amountCents: schema.payoutAdjustments.amountCents,
      reason: schema.payoutAdjustments.reason,
      number: schema.orders.number,
    })
    .from(schema.payoutAdjustments)
    .innerJoin(schema.overpayments, eq(schema.overpayments.id, schema.payoutAdjustments.overpaymentId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.overpayments.orderId))
    .orderBy(asc(schema.payoutAdjustments.createdAt), asc(schema.payoutAdjustments.id));
  const adjustmentsOf = new Map<string, PayoutAdjustment[]>();
  for (const a of adjustmentRows)
    adjustmentsOf.set(a.payoutId, [
      ...(adjustmentsOf.get(a.payoutId) ?? []),
      { id: a.id, amountCents: a.amountCents, reason: a.reason, orderNumber: orderNumber(a.number) },
    ]);
  const payouts: Payout[] = payoutRows.map((p) => ({
    id: p.id,
    personId: p.userId,
    period: { from: p.periodStart, to: p.periodEnd },
    jobs: finishedRows.filter((j) => {
      if (j.installerId !== p.userId) return false;
      const day = localDate(j.finishedAt!);
      return day >= p.periodStart && day <= p.periodEnd;
    }).length,
    accruedCents: p.amountCents,
    dueDate: p.dueOn,
    status: p.status,
    ...(p.paidAt && { paidOn: paidOnOf.get(p.id) ?? localDate(p.paidAt) }),
    ...(p.method && { method: p.method }),
    ...(p.proofFileId && { proof: true }),
    ...(adjustmentsOf.has(p.id) && { adjustments: adjustmentsOf.get(p.id) }),
  }));

  // An unmatched Pix is already income in the ledger; a row whose entry is missing has nothing to match.
  const unmatchedRows = await db
    .select({
      unmatched: schema.unmatchedPayments,
      paidAt: schema.payments.paidAt,
      payer: schema.payments.payerNameMasked,
      entryId: schema.ledgerEntries.id,
    })
    .from(schema.unmatchedPayments)
    .innerJoin(schema.payments, eq(schema.payments.id, schema.unmatchedPayments.paymentId))
    .innerJoin(
      schema.ledgerEntries,
      and(eq(schema.ledgerEntries.paymentId, schema.payments.id), isNull(schema.ledgerEntries.deletedAt)),
    )
    .orderBy(asc(schema.payments.paidAt));
  const unmatchedPix: UnmatchedPix[] = unmatchedRows.map(({ unmatched, paidAt, payer, entryId }) => ({
    id: unmatched.id,
    ledgerEntryId: entryId,
    receivedAt: localInstant(paidAt),
    payerMasked: payer ?? "—",
    // No booking writes «other» (the enum keeps it for later); it reads as an unknown txid.
    reason: unmatched.reason === "other" ? "unknown_txid" : unmatched.reason,
    ...(unmatched.resolvedBy && { resolvedBy: unmatched.resolvedBy }),
    ...(unmatched.resolvedAt && { resolvedAt: localInstant(unmatched.resolvedAt) }),
  }));

  // The database keeps whether an NFS-e was issued, not its number (issuing comes in Phase D).
  const issuedRows = await db
    .select({ number: schema.orders.number })
    .from(schema.orders)
    .where(and(isNull(schema.orders.deletedAt), eq(schema.orders.nfseStatus, "issued")));
  const nfseByOrder = Object.fromEntries(issuedRows.map((o) => [orderNumber(o.number), "—"]));

  // No package table yet: every month with ledger rows has a draft; approval is screen state until B-27.
  const months = [...new Set(ledger.map((e) => monthOf(e.date)))].sort();
  const accountantPackages: AccountantPackage[] = months.map((month) => ({ month, status: "draft" }));

  return {
    ledger,
    payouts,
    payModels,
    unmatchedPix,
    nfseByOrder,
    accountantPackages,
    orders: ordersData.orders,
    clients: ordersData.clients,
    people: ordersData.people,
    calendar: await loadFinanceCalendar(db, now, ledger[0]?.date),
    payments: ordersData.payments,
    // The owner's alone (the same reader as `payments`): paid orders without the installer's pay.
    ...(options.payments === true && { unaccrued: await unaccruedOrders(db) }),
    ...(options.payments === true && { overpayments: await loadOverpayments(db, now) }),
    onServer: true,
  };
}

/**
 * S1e-2f: the overpayments open for the owner's decision, then those he withheld or waived in the
 * last 90 days, newest first (closed ones are owed again and need nothing).
 */
export async function loadOverpayments(db: DbExecutor, now: Date): Promise<Overpayment[]> {
  const since = new Date(now.getTime() - 90 * 86_400_000);
  const found = await db
    .select({
      row: schema.overpayments,
      number: schema.orders.number,
      partnerName: schema.partners.name,
    })
    .from(schema.overpayments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.overpayments.orderId))
    .leftJoin(schema.partners, eq(schema.partners.id, schema.overpayments.partnerId))
    .where(
      sql`${schema.overpayments.status} = 'open'
          or (${schema.overpayments.status} in ('withheld', 'waived') and ${schema.overpayments.decidedAt} >= ${since})`,
    );
  const when = ({ row }: (typeof found)[number]) => (row.decidedAt ?? row.createdAt).getTime();
  // Open first, then each group newest first.
  const sorted = [...found].sort((a, b) =>
    (a.row.status === "open") === (b.row.status === "open")
      ? when(b) - when(a)
      : a.row.status === "open"
        ? -1
        : 1,
  );
  return sorted.map(({ row, number, partnerName }) => ({
    id: row.id,
    kind: row.kind,
    personId: (row.userId ?? row.partnerId)!,
    partnerName: partnerName ?? null,
    orderNumber: orderNumber(number),
    paidCents: row.paidCents,
    amountCents: row.amountCents,
    status: row.status as Overpayment["status"],
    reason: row.reason,
    on: localDate(row.decidedAt ?? row.createdAt),
  }));
}
