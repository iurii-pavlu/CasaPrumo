/**
 * «Пакет бухгалтеру» (S-14, A-24b; docs/BACKEND.md §4.8): the month's
 * revenue with NFS-e numbers, expenses with receipts and payouts (installers' pay and partner commissions, B-42),
 * built on day 3 of the next month as a draft that the owner approves before
 * it is emailed. Pure functions over ledger-shaped rows, reused in Phase B.
 *
 * The CSV goes to a Brazilian accountant, so it is always in Portuguese,
 * whatever language the owner uses in the app.
 */
import type { AccountantPackage, LedgerEntry, UnmatchedPix } from "@/demo/finance";
import ptFinance from "@/i18n/messages/pt-BR/finance.json";
import type { Role } from "@/demo/types";
import { csvMoney, toCsv } from "@/lib/csv";
import { sumCents } from "@/lib/money";
import { canEditFinance } from "@/lib/permissions";
import { nextBusinessDay, nextMonth } from "./taxes";

/** "2026-11" → { from: "2026-11-01", to: "2026-11-30" }. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** Day the draft is built: day `buildDay` of the next month, moved to a business day. */
export function packageBuildDate(month: string, buildDay: number): string {
  return nextBusinessDay(`${nextMonth(month)}-${String(buildDay).padStart(2, "0")}`);
}

export interface PackageIncome {
  entry: LedgerEntry;
  /** NFS-e number, null when none was issued. */
  nfse: string | null;
}

export interface PackageContent {
  month: string;
  /** Dates covered so far: the whole month once it has ended. */
  period: { from: string; to: string };
  /** The month has ended. */
  complete: boolean;
  buildDate: string;
  income: PackageIncome[];
  /** Expenses (without payouts) and investments, with or without a receipt. */
  expenses: LedgerEntry[];
  /** Payouts paid in the month: installers' pay and partner commissions (ledger expenses of category "payouts"). */
  payouts: LedgerEntry[];
  totals: { incomeCents: number; expenseCents: number; investmentCents: number; payoutsCents: number };
  /** What the accountant will ask about; zero everywhere means ready to send. */
  issues: { incomeWithoutNfse: number; unmatchedPix: number; expensesWithoutReceipt: number };
}

/**
 * The package for a month, as of `today`. Income linked to an order needs an
 * NFS-e; income still in «Pix без заказа» is counted apart (match it first,
 * then issue the NFS-e for that order).
 */
export function packageContent(
  month: string,
  ledger: readonly LedgerEntry[],
  nfseByOrder: Readonly<Record<string, string>>,
  unmatched: readonly UnmatchedPix[],
  today: string,
  buildDay: number,
): PackageContent {
  const range = monthRange(month);
  const complete = today > range.to;
  const period = { from: range.from, to: complete ? range.to : today };
  const rows = ledger
    .filter((e) => e.date >= period.from && e.date <= period.to)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const openPix = new Set(unmatched.filter((u) => !u.resolvedAt).map((u) => u.ledgerEntryId));

  const income = rows
    .filter((e) => e.type === "income")
    .map((entry) => ({ entry, nfse: entry.orderNumber ? (nfseByOrder[entry.orderNumber] ?? null) : null }));
  const expenses = rows.filter(
    (e) => e.type === "investment" || (e.type === "expense" && e.category !== "payouts"),
  );
  const payouts = rows.filter((e) => e.type === "expense" && e.category === "payouts");
  const cents = (list: readonly LedgerEntry[]) => sumCents(list.map((e) => e.amountCents));

  return {
    month,
    period,
    complete,
    buildDate: packageBuildDate(month, buildDay),
    income,
    expenses,
    payouts,
    totals: {
      incomeCents: cents(income.map((i) => i.entry)),
      expenseCents: cents(expenses.filter((e) => e.type === "expense")),
      investmentCents: cents(expenses.filter((e) => e.type === "investment")),
      payoutsCents: cents(payouts),
    },
    issues: {
      // A refund's minus line (S1) is money given back: it needs no NFS-e of its own.
      incomeWithoutNfse: income.filter(
        (i) => i.nfse === null && i.entry.amountCents > 0 && !openPix.has(i.entry.id),
      ).length,
      unmatchedPix: income.filter((i) => openPix.has(i.entry.id)).length,
      expensesWithoutReceipt: [...expenses, ...payouts].filter((e) => !e.receipt).length,
    },
  };
}

/**
 * Owner approval of a draft (docs/BACKEND.md §4.8: draft → owner approves →
 * email). Refused for any other role, before the draft is built, and twice.
 * Open issues do not block: the owner decides, the screen shows them.
 */
export function approvePackage(
  role: Role,
  pkg: AccountantPackage,
  buildDay: number,
  today: string,
  approvedBy: string,
): AccountantPackage {
  if (!canEditFinance(role)) throw new Error(`Role ${role} cannot approve the accountant package`);
  if (pkg.status === "approved") throw new Error(`Package ${pkg.month} is already approved`);
  if (today < packageBuildDate(pkg.month, buildDay)) {
    throw new Error(`Package ${pkg.month} is not built yet`);
  }
  return { ...pkg, status: "approved", approvedBy, approvedOn: today };
}

/** Column headers of the package CSV (Portuguese, for the accountant). */
export const packageCsvHeaders = [
  "Seção",
  "Data",
  "Descrição",
  "Categoria",
  "Forma de pagamento",
  "Valor (R$)",
  "Pedido",
  "NFS-e",
  "Comprovante",
] as const;

const sections = { income: "Receita", expense: "Despesa", investment: "Investimento", payouts: "Repasse" };
const pt = ptFinance.finance;

/** dd/mm/yyyy, the way the accountant's spreadsheet reads dates. */
function brDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** The package as CSV: income, then expenses and investments, then payouts. */
export function packageCsv(content: PackageContent): string {
  const line = (section: string, e: LedgerEntry, nfse: string) => [
    section,
    brDate(e.date),
    e.description["pt-BR"],
    pt.categories[e.category],
    pt.methods[e.method],
    csvMoney(e.amountCents),
    e.orderNumber ?? "",
    nfse,
    e.receipt ? "sim" : "não",
  ];
  return toCsv([
    packageCsvHeaders,
    ...content.income.map(({ entry, nfse }) => line(sections.income, entry, nfse ?? "")),
    ...content.expenses.map((e) =>
      line(e.type === "investment" ? sections.investment : sections.expense, e, ""),
    ),
    ...content.payouts.map((e) => line(sections.payouts, e, "")),
  ]);
}

/** casa-prumo-contador-2026-11.csv */
export function packageFileName(month: string): string {
  return `casa-prumo-contador-${month}.csv`;
}
