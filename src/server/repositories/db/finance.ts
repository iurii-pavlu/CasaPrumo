/**
 * Finance from PostgreSQL (B-06b): the ledger, payouts, pay models, the
 * unmatched Pix inbox and the accountant package months, in the shapes the
 * Phase A Finance tabs read (`FinanceData`). Orders, clients and people come
 * from the Orders repository, so every section names them the same way.
 */
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ServiceKind as ClientServiceKind } from "@/demo/clients";
import type { ChannelId } from "@/demo/marketing";
import type {
  AccountantPackage,
  LedgerEntry,
  LedgerMethod,
  PayModel,
  Payout,
  ServiceKind,
  UnmatchedPix,
} from "@/demo/finance";
import type { FinanceData } from "@/features/finance/data";
import { messages } from "@/i18n/messages";
import type { DbExecutor } from "@/server/audit/types";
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
    onServer: true,
  };
}
