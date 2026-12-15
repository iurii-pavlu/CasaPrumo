/**
 * Report builder of Reports → Отчёты (S-22, docs/PLANNER_DEV.md §5.13):
 * type × period × city → one table that the screen previews and exports to
 * CSV or PDF. Pure functions over `ReportSources`, which the server loads
 * from a repository (B-06c: the demo set or the database); the demo set is the
 * default for tests. Money is integer centavos.
 *
 * Every figure comes from the same functions as the screen it overlaps, so
 * they agree: P&L and channels/installers use `pnlTotals`, `byCategory` and
 * `breakdown` of Finance (A-23); orders use the paid orders of Orders and
 * Goals; contractors use the campaigns of Marketing (A-15).
 */
import type { CityFilter } from "@/components/shell/city-filter";
import { clients, orders } from "@/demo/orders";
import { people } from "@/demo/company";
import { financePeriods, ledgerEntries, type FinancePeriodId, type LedgerEntry } from "@/demo/finance";
import { campaigns, marketingPeriod, type Campaign } from "@/demo/marketing";
import type { Client, LocalizedText, Order, Person } from "@/demo/types";
import {
  breakdown,
  byCategory,
  inPeriod,
  pnlTotals,
  UNALLOCATED,
  type Period,
} from "@/features/finance/logic";
import { csvMoney, toCsv, type CsvValue } from "@/lib/csv";
import { roundCents, sumCents } from "@/lib/money";

/** The records a report reads: Orders, Finance, Team and Marketing data. */
export interface ReportSources {
  orders: readonly Order[];
  clients: readonly Client[];
  ledger: readonly LedgerEntry[];
  people: readonly Person[];
  campaigns: readonly Campaign[];
}

/** The Phase A demo set: the default of the tests. */
export const demoReportSources: ReportSources = { orders, clients, ledger: ledgerEntries, people, campaigns };

export const reportTypes = ["pnl", "orders", "channels", "contractors", "installers"] as const;
export type ReportType = (typeof reportTypes)[number];

export const reportPeriods = Object.keys(financePeriods) as FinancePeriodId[];

/**
 * Periods a report type has dated records for. Ledger entries and paid
 * orders are dated, so P&L, orders, channels and installers cover every
 * period. Campaign spend and leads exist only as the Marketing week's totals
 * (`marketingPeriod`), so the contractors report offers that week only and
 * never shows a weekly figure under a month or sprint label.
 */
export function periodsFor(type: ReportType): FinancePeriodId[] {
  if (type !== "contractors") return reportPeriods;
  return reportPeriods.filter((p) => {
    const range = financePeriods[p];
    return range.from === marketingPeriod.from && range.to === marketingPeriod.to;
  });
}

/** The spec with a period its type supports (the first one when it does not). */
export function normalizeSpec(spec: ReportSpec): ReportSpec {
  const periods = periodsFor(spec.type);
  return periods.includes(spec.period) ? spec : { ...spec, period: periods[0] };
}

export interface ReportSpec {
  type: ReportType;
  period: FinancePeriodId;
  city: CityFilter;
}

/**
 * Text that the screen translates. `line` are the report's own words
 * (revenue, costs, profit, total…), the rest are names from other sections.
 */
export type TextRef =
  | { ns: "line"; key: ReportLine; count?: number }
  | { ns: "category" | "channel" | "city" | "person" | "status"; key: string }
  | { ns: "localized"; value: LocalizedText }
  | { ns: "raw"; value: string };

export type ReportLine = "revenue" | "costs" | "profit" | "total" | "totalOrders" | "unallocated";

export type ColumnKind = "text" | "money" | "count" | "date";
export type Cell = TextRef | number | string | null;

export interface ReportColumn {
  id: string;
  kind: ColumnKind;
}

export interface ReportRow {
  id: string;
  cells: Record<string, Cell>;
  /** `group` = a P&L heading line (revenue, costs) with its subtotal. */
  emphasis?: "group";
}

export type ReportNote = "cashBasis" | "cityOnlyAllocated" | "campaignsWeekOnly" | "noPayouts";

export interface Report {
  spec: ReportSpec;
  /** Dates the figures cover; for contractors the campaign week. */
  range: Period;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: Record<string, Cell>;
  notes: ReportNote[];
}

const text = (ns: "category" | "channel" | "city" | "person" | "status", key: string): TextRef => ({
  ns,
  key,
});
const line = (key: ReportLine, count?: number): TextRef => ({ ns: "line", key, count });

/** Ledger entries of a city: entries tied to another city or to none drop out. */
function entriesIn(city: CityFilter, entries: readonly LedgerEntry[]): LedgerEntry[] {
  return entries.filter((e) => city === "all" || e.cityId === city);
}

function cityNotes(city: CityFilter): ReportNote[] {
  return city === "all" ? [] : ["cityOnlyAllocated"];
}

function pnlReport(spec: ReportSpec, range: Period, src: ReportSources): Report {
  const entries = entriesIn(spec.city, src.ledger);
  const totals = pnlTotals(entries, range);
  const lines = (type: "income" | "expense"): ReportRow[] =>
    byCategory(entries, type, range).map((l) => ({
      id: `${type}-${l.category}`,
      cells: { line: text("category", l.category), amount: l.amountCents },
    }));
  return {
    spec,
    range,
    columns: [
      { id: "line", kind: "text" },
      { id: "amount", kind: "money" },
    ],
    rows: [
      { id: "revenue", emphasis: "group", cells: { line: line("revenue"), amount: totals.incomeCents } },
      ...lines("income"),
      { id: "costs", emphasis: "group", cells: { line: line("costs"), amount: totals.expenseCents } },
      ...lines("expense"),
    ],
    totals: { line: line("profit"), amount: totals.profitCents },
    notes: ["cashBasis", ...cityNotes(spec.city)],
  };
}

/** Orders paid in the period, oldest first: the same records as Orders and Goals. */
export function paidOrdersIn(range: Period, city: CityFilter, source: readonly Order[] = orders): Order[] {
  return source
    .filter((o) => o.status === "paid" && o.paidAt !== undefined)
    .filter((o) => inPeriod({ date: o.paidAt! }, range))
    .filter((o) => city === "all" || o.cityId === city)
    .sort((a, b) => a.paidAt!.localeCompare(b.paidAt!) || a.number.localeCompare(b.number));
}

function ordersReport(spec: ReportSpec, range: Period, src: ReportSources): Report {
  const paid = paidOrdersIn(range, spec.city, src.orders);
  return {
    spec,
    range,
    columns: [
      { id: "paidAt", kind: "date" },
      { id: "number", kind: "text" },
      { id: "client", kind: "text" },
      { id: "city", kind: "text" },
      { id: "job", kind: "text" },
      { id: "source", kind: "text" },
      { id: "amount", kind: "money" },
    ],
    rows: paid.map((o) => ({
      id: o.number,
      cells: {
        paidAt: o.paidAt!,
        number: { ns: "raw", value: o.number },
        client: { ns: "raw", value: src.clients.find((c) => c.id === o.clientId)?.firstName ?? "—" },
        city: text("city", o.cityId),
        job: { ns: "localized", value: o.title },
        source: { ns: "localized", value: o.source },
        amount: o.amountCents ?? 0,
      },
    })),
    totals: {
      paidAt: line("totalOrders", paid.length),
      amount: sumCents(paid.map((o) => o.amountCents ?? 0)),
    },
    notes: cityNotes(spec.city),
  };
}

function breakdownTotals(entries: readonly LedgerEntry[], range: Period) {
  const t = pnlTotals(entries, range);
  return { income: t.incomeCents, expense: t.expenseCents, result: t.profitCents };
}

function channelsReport(spec: ReportSpec, range: Period, src: ReportSources): Report {
  const entries = entriesIn(spec.city, src.ledger);
  return {
    spec,
    range,
    columns: [
      { id: "channel", kind: "text" },
      { id: "income", kind: "money" },
      { id: "expense", kind: "money" },
      { id: "result", kind: "money" },
    ],
    rows: breakdown(entries, "channel", range).map((r) => ({
      id: r.key,
      cells: {
        channel: r.key === UNALLOCATED ? line("unallocated") : text("channel", r.key),
        income: r.incomeCents,
        expense: r.expenseCents,
        result: r.resultCents,
      },
    })),
    totals: { channel: line("total"), ...breakdownTotals(entries, range) },
    notes: ["cashBasis", ...cityNotes(spec.city)],
  };
}

/** Paid jobs of a person in the period: their order-linked income entries. */
function jobsOf(personId: string, entries: readonly LedgerEntry[], range: Period): number {
  return entries.filter(
    (e) => e.type === "income" && e.personId === personId && e.orderNumber && inPeriod(e, range),
  ).length;
}

function installersReport(spec: ReportSpec, range: Period, src: ReportSources): Report {
  const entries = entriesIn(spec.city, src.ledger);
  const installers = new Set(src.people.filter((p) => p.role === "installer").map((p) => p.id));
  const rows = breakdown(entries, "person", range).filter((r) => installers.has(r.key));
  const sum = (pick: (r: (typeof rows)[number]) => number) => sumCents(rows.map(pick));
  return {
    spec,
    range,
    columns: [
      { id: "person", kind: "text" },
      { id: "jobs", kind: "count" },
      { id: "income", kind: "money" },
      { id: "expense", kind: "money" },
      { id: "result", kind: "money" },
    ],
    rows: rows.map((r) => ({
      id: r.key,
      cells: {
        person: text("person", r.key),
        jobs: jobsOf(r.key, entries, range),
        income: r.incomeCents,
        expense: r.expenseCents,
        result: r.resultCents,
      },
    })),
    totals: {
      person: line("total"),
      jobs: rows.reduce((n, r) => n + jobsOf(r.key, entries, range), 0),
      income: sum((r) => r.incomeCents),
      expense: sum((r) => r.expenseCents),
      result: sum((r) => r.resultCents),
    },
    notes: ["cashBasis", "noPayouts", ...cityNotes(spec.city)],
  };
}

/** Cost per lead in whole centavos; null without leads. */
export function costPerLeadCents(spendCents: number, leads: number): number | null {
  return leads > 0 ? roundCents(spendCents / leads) : null;
}

/**
 * The ad contractors' campaigns, each under the contractor who runs it
 * (`Campaign.contractorId`). Campaign figures exist for the Marketing week
 * only, so `periodsFor` offers only that week and the note says why.
 */
function contractorsReport(spec: ReportSpec, range: Period, src: ReportSources): Report {
  const rows: Campaign[] = src.campaigns.filter((c) => spec.city === "all" || c.cityId === spec.city);
  const spend = sumCents(rows.map((c) => c.spendCents));
  const leads = rows.reduce((n, c) => n + c.leads, 0);
  return {
    spec,
    range,
    columns: [
      { id: "contractor", kind: "text" },
      { id: "campaign", kind: "text" },
      { id: "channel", kind: "text" },
      { id: "city", kind: "text" },
      { id: "status", kind: "text" },
      { id: "spend", kind: "money" },
      { id: "leads", kind: "count" },
      { id: "costPerLead", kind: "money" },
    ],
    rows: rows.map((c) => ({
      id: c.code,
      cells: {
        contractor: text("person", c.contractorId),
        campaign: { ns: "raw", value: `${c.code} · ${c.name}` },
        channel: text("channel", c.channel),
        city: text("city", c.cityId),
        status: text("status", c.status),
        spend: c.spendCents,
        leads: c.leads,
        costPerLead: costPerLeadCents(c.spendCents, c.leads),
      },
    })),
    totals: { contractor: line("total"), spend, leads, costPerLead: costPerLeadCents(spend, leads) },
    notes: ["campaignsWeekOnly"],
  };
}

/**
 * Builds the report the screen previews and exports. A period the type has
 * no dated records for is replaced by a supported one (`normalizeSpec`), and
 * the report's `spec` says which period it really covers.
 */
export function buildReport(requested: ReportSpec, src: ReportSources = demoReportSources): Report {
  const spec = normalizeSpec(requested);
  const range = financePeriods[spec.period];
  switch (spec.type) {
    case "pnl":
      return pnlReport(spec, range, src);
    case "orders":
      return ordersReport(spec, range, src);
    case "channels":
      return channelsReport(spec, range, src);
    case "installers":
      return installersReport(spec, range, src);
    case "contractors":
      return contractorsReport(spec, range, src);
  }
}

export interface ReportCsvLabels {
  column: (id: string) => string;
  text: (ref: TextRef) => string;
  date: (iso: string) => string;
}

/** A whole-number cell (counts, tokens); written as text, which digits pass unchanged. */
export function csvCount(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Expected a count, got ${value}`);
  return String(value);
}

function csvValue(kind: ColumnKind, cell: Cell, labels: ReportCsvLabels): CsvValue {
  if (cell === null || cell === undefined) return "";
  if (kind === "money" && typeof cell === "number") return csvMoney(cell);
  if (kind === "count" && typeof cell === "number") return csvCount(cell);
  if (kind === "date" && typeof cell === "string") return labels.date(cell);
  if (typeof cell === "object") return labels.text(cell);
  return String(cell);
}

/**
 * The previewed table as CSV through the shared writer (src/lib/csv.ts):
 * header, rows, then the totals line. Money as plain decimals («4870,00»),
 * so the sheet can sum it; text cells are escaped against formulas.
 */
export function reportCsv(report: Report, labels: ReportCsvLabels): string {
  const encode = (cells: Record<string, Cell>) =>
    report.columns.map((c) => csvValue(c.kind, cells[c.id] ?? null, labels));
  return toCsv([
    report.columns.map((c) => labels.column(c.id)),
    ...report.rows.map((r) => encode(r.cells)),
    encode(report.totals),
  ]);
}

/** e.g. casa-prumo-pnl-2026-11-30-2026-12-06-all.csv */
export function reportFileName(report: Report, extension: "csv" | "pdf" = "csv"): string {
  return specFileName(report.spec, extension);
}

/** The file name of the report `requested` gives (its period as `normalizeSpec` settles it). */
export function specFileName(requested: ReportSpec, extension: "csv" | "pdf" = "csv"): string {
  const { type, period, city } = normalizeSpec(requested);
  const range = financePeriods[period];
  return `casa-prumo-${type}-${range.from}-${range.to}-${city}.${extension}`;
}

/** Spec from the print page's query; unknown values fall back to the defaults. */
export function parseReportSpec(
  type: string | undefined,
  period: string | undefined,
  city: string | undefined,
): ReportSpec {
  const cityIds = ["all", "blumenau", "balneario-camboriu"];
  return normalizeSpec({
    type: (reportTypes as readonly string[]).includes(type ?? "") ? (type as ReportType) : "pnl",
    period: (reportPeriods as readonly string[]).includes(period ?? "")
      ? (period as FinancePeriodId)
      : "week",
    city: cityIds.includes(city ?? "") ? (city as CityFilter) : "all",
  });
}
