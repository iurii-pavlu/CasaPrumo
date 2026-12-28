/**
 * Report builder of Reports → Отчёты (S-22, docs/PLANNER_DEV.md §5.13):
 * type × period × city → one table that the screen previews and exports to
 * CSV or PDF. Pure functions over `ReportSources`, which the server loads
 * from a repository (the demo set or the database, C-18). Money is integer
 * centavos.
 *
 * No figure is counted a second way; each comes from the function or view of
 * the screen it overlaps:
 * - P&L and the money of the channels: `pnlTotals`, `byCategory` and
 *   `breakdown` of Finance over the same ledger rows;
 * - orders: the paid orders of Orders and Finance;
 * - ads and contractors: `v_channel_performance`, the view behind the CAC of
 *   Metrics (docs/BACKEND.md §11.1);
 * - installers: the orders of their team, as Team counts them, the accruals of
 *   Finance → Выплаты, and the payout expenses of the P&L.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import type { LedgerEntry, Payout } from "@/demo/finance";
import type { MetricsChannelId } from "@/demo/metrics";
import type { CityId, Client, LocalizedText, Order, Person } from "@/demo/types";
import {
  breakdown,
  byCategory,
  inPeriod,
  pnlTotals,
  UNALLOCATED,
  type Period,
} from "@/features/finance/logic";
import type { CampaignChannel } from "@/features/marketing/campaign-logic";
import { roas } from "@/features/marketing/logic";
import { cacCents, MIN_N } from "@/features/metrics/logic";
import { csvMoney, toCsv, type CsvValue } from "@/lib/csv";
import { roundCents, sumCents } from "@/lib/money";
import {
  dayBefore,
  isReportRange,
  isWholeMonths,
  reportPeriodIds,
  type ReportCalendar,
  type ReportPeriodId,
} from "./period";

/** What an ad channel or a campaign cost and brought over the report's days. */
export interface AdFigures {
  /** Null: no spend was entered for the period, which is not R$ 0. */
  spendCents: number | null;
  /** The latest day with spend entered up to the period's end, also one before the period. */
  spendThrough: string | null;
  leads: number;
  quotes: number;
  /** Orders paid. */
  orders: number;
  /** Their agreed amount. */
  revenueCents: number;
}

export interface ChannelFigures extends AdFigures {
  channel: MetricsChannelId;
  /** Null: a campaign of every city, or an event whose city is not known. */
  cityId: CityId | null;
}

export interface CampaignFigures extends AdFigures {
  code: string;
  name: string;
  channel: CampaignChannel;
  /** Where the ad is shown; null for every city. */
  cityId: CityId | null;
  status: "active" | "paused" | "closed";
  contractor: LocalizedText;
}

/** The records a report reads; the server loads only what its type needs. */
export interface ReportSources {
  today: string;
  orders: readonly Order[];
  clients: readonly Client[];
  ledger: readonly LedgerEntry[];
  people: readonly Person[];
  payouts: readonly Payout[];
  /** Who was on the team of each order (`order_installers`). */
  team: readonly { orderNumber: string; personId: string }[];
  /** For the report's days, per channel and city. */
  channels: readonly ChannelFigures[];
  /** For the report's days: the campaigns that a contractor runs. */
  campaigns: readonly CampaignFigures[];
  /** The demo's ad figures, which exist for one week only. */
  adWeekOnly?: boolean;
}

export const reportTypes = ["pnl", "orders", "channels", "ads", "contractors", "installers"] as const;
export type ReportType = (typeof reportTypes)[number];

/** Reports made of ad figures. */
const adTypes: readonly ReportType[] = ["ads", "contractors"];

/** What the reader asked for, before the calendar gives it dates. */
export interface ReportRequest {
  type: ReportType;
  period: ReportPeriodId;
  /** The days of a `custom` period. */
  range?: Period;
}

export interface ReportSpec {
  type: ReportType;
  period: ReportPeriodId;
  range: Period;
  city: CityFilter;
}

/** Periods a report type has figures for: all of them, or in the demo the one week with ad figures. */
export function periodsFor(type: ReportType, calendar: ReportCalendar): readonly ReportPeriodId[] {
  return calendar.adWeekOnly && adTypes.includes(type) ? ["week"] : reportPeriodIds;
}

/** The request of an address or a route; null when a value is not a known one. */
export function parseReportRequest(params: Pick<URLSearchParams, "get">): ReportRequest | null {
  const type = params.get("type") ?? "pnl";
  const period = params.get("period") ?? "week";
  if (!(reportTypes as readonly string[]).includes(type)) return null;
  if (!(reportPeriodIds as readonly string[]).includes(period)) return null;
  const request = { type: type as ReportType, period: period as ReportPeriodId };
  if (period !== "custom") return request;
  return { ...request, range: { from: params.get("from") ?? "", to: params.get("to") ?? "" } };
}

/** The request with its dates; null when the picked days are not a period a report may cover. */
export function resolveSpec(
  request: ReportRequest,
  city: CityFilter,
  calendar: ReportCalendar,
): ReportSpec | null {
  const { type } = request;
  const periods = periodsFor(type, calendar);
  const period = periods.includes(request.period) ? request.period : periods[0]!;
  if (period !== "custom") return { type, period, city, range: calendar.periods[period] };
  if (!request.range || !isReportRange(request.range, calendar.today)) return null;
  return { type, period, city, range: request.range };
}

/** The same report in an address: the screen, its print page and the download. */
export function reportQuery({ type, period, range, city }: ReportSpec): URLSearchParams {
  return new URLSearchParams({
    type,
    period,
    ...(period === "custom" && { from: range.from, to: range.to }),
    city,
  });
}

/**
 * Text that the screen translates. `line` are the report's own words
 * (revenue, costs, profit, total…), the rest are names from other sections.
 */
export type TextRef =
  | { ns: "line"; key: ReportLine; count?: number }
  /** An installer's pay for work in more than one city. */
  | { ns: "payNoCity"; person: LocalizedText }
  | { ns: "category" | "channel" | "adChannel" | "campaignChannel" | "city" | "status"; key: string }
  | { ns: "localized"; value: LocalizedText }
  | { ns: "raw"; value: string };

export type ReportLine =
  | "revenue"
  | "costs"
  | "profit"
  | "total"
  | "totalOrders"
  | "unallocated"
  | "incomeNoCity"
  | "costsNoCity"
  | "payoutsNoCity";

export type ColumnKind = "text" | "money" | "count" | "ratio" | "date";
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

export type ReportNoteId =
  | "cashBasis"
  | "cityOnlyAllocated"
  | "agreedAmount"
  | "adWeekOnly"
  | "spendLate"
  | "sharedSpend"
  | "fewData"
  | "contractorsOnly"
  | "campaignCity"
  | "paidOut"
  | "payNoCity"
  | "accruedMonths"
  | "sharedOrders"
  | "noInstaller";

export interface ReportNote {
  id: ReportNoteId;
  /** The day a note speaks of (`spendLate`). */
  date?: string;
}

export interface Report {
  spec: ReportSpec;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: Record<string, Cell>;
  /** Lines under the totals and not in them: one city's money report names what it leaves out. */
  outside?: ReportRow[];
  notes: ReportNote[];
}

/** What of a report its reader may see (`reportDetail`, report-access.ts). */
export interface ReportDetail {
  /** Where an order came from: Orders and Marketing. */
  orderSource: boolean;
  /** Orders and revenue of each installer: Team. */
  installerOrders: boolean;
}

const text = (ns: Extract<TextRef, { key: string }>["ns"], key: string): TextRef => ({ ns, key }) as TextRef;
const localized = (value: LocalizedText): TextRef => ({ ns: "localized", value });
const line = (key: ReportLine, count?: number): TextRef => ({
  ns: "line",
  key,
  ...(count !== undefined && { count }),
});
const notesOf = (...ids: (ReportNoteId | false)[]): ReportNote[] =>
  ids.flatMap((id) => (id === false ? [] : [{ id }]));

/** Ledger entries of a city: entries tied to another city or to none drop out. */
function entriesIn(city: CityFilter, entries: readonly LedgerEntry[]): LedgerEntry[] {
  return entries.filter((e) => city === "all" || e.cityId === city);
}

/**
 * What the money report of one city leaves out, each part with its own line in
 * the table, so a file without the notes cannot pass off the city's result as
 * all there is: income of no city, common costs, and payouts for work in
 * several cities. The cities' results and these lines, counted once, make the
 * result of «Все города».
 */
function outsideCity(
  spec: ReportSpec,
  src: ReportSources,
  cells: (label: TextRef, entries: LedgerEntry[]) => Record<string, Cell>,
): ReportRow[] {
  if (spec.city === "all") return [];
  const noCity = src.ledger.filter((e) => !e.cityId && inPeriod(e, spec.range));
  const parts: [ReportLine, LedgerEntry[]][] = [
    ["incomeNoCity", noCity.filter((e) => e.type === "income")],
    ["costsNoCity", noCity.filter((e) => e.type === "expense" && e.category !== "payouts")],
    ["payoutsNoCity", noCity.filter((e) => e.type === "expense" && e.category === "payouts")],
  ];
  return parts
    .filter(([, entries]) => entries.length > 0)
    .map(([key, entries]) => ({ id: key, cells: cells(line(key), entries) }));
}

function pnlReport(spec: ReportSpec, src: ReportSources): Report {
  const entries = entriesIn(spec.city, src.ledger);
  const totals = pnlTotals(entries, spec.range);
  const lines = (type: "income" | "expense"): ReportRow[] =>
    byCategory(entries, type, spec.range).map((l) => ({
      id: `${type}-${l.category}`,
      cells: { line: text("category", l.category), amount: l.amountCents },
    }));
  return {
    spec,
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
    outside: outsideCity(spec, src, (label, own) => {
      const { incomeCents, expenseCents } = pnlTotals(own, spec.range);
      return { line: label, amount: incomeCents + expenseCents };
    }),
    notes: notesOf("cashBasis", spec.city !== "all" && "cityOnlyAllocated"),
  };
}

/** Orders paid in the period, oldest first: the same records as Orders and Goals. */
export function paidOrdersIn(range: Period, city: CityFilter, source: readonly Order[]): Order[] {
  return source
    .filter((o) => o.status === "paid" && o.paidAt !== undefined)
    .filter((o) => inPeriod({ date: o.paidAt! }, range))
    .filter((o) => city === "all" || o.cityId === city)
    .sort((a, b) => a.paidAt!.localeCompare(b.paidAt!) || a.number.localeCompare(b.number));
}

const amountOf = (orders: readonly Order[]) => sumCents(orders.map((o) => o.amountCents ?? 0));

function ordersReport(spec: ReportSpec, src: ReportSources, detail: ReportDetail): Report {
  const paid = paidOrdersIn(spec.range, spec.city, src.orders);
  return {
    spec,
    columns: [
      { id: "paidAt", kind: "date" },
      { id: "number", kind: "text" },
      { id: "client", kind: "text" },
      { id: "city", kind: "text" },
      { id: "job", kind: "text" },
      ...(detail.orderSource ? [{ id: "source", kind: "text" } as const] : []),
      { id: "amount", kind: "money" },
    ],
    // Cells are written one by one: a new field of an order or a client never leaks into a file.
    rows: paid.map((o) => ({
      id: o.number,
      cells: {
        paidAt: o.paidAt!,
        number: { ns: "raw", value: o.number },
        client: { ns: "raw", value: src.clients.find((c) => c.id === o.clientId)?.firstName ?? "—" },
        city: text("city", o.cityId),
        job: localized(o.title),
        ...(detail.orderSource && { source: localized(o.source) }),
        amount: o.amountCents ?? 0,
      },
    })),
    totals: { paidAt: line("totalOrders", paid.length), amount: amountOf(paid) },
    notes: notesOf("agreedAmount"),
  };
}

function breakdownTotals(entries: readonly LedgerEntry[], range: Period) {
  const t = pnlTotals(entries, range);
  return { income: t.incomeCents, expense: t.expenseCents, result: t.profitCents };
}

function channelsReport(spec: ReportSpec, src: ReportSources): Report {
  const entries = entriesIn(spec.city, src.ledger);
  return {
    spec,
    columns: [
      { id: "channel", kind: "text" },
      { id: "income", kind: "money" },
      { id: "expense", kind: "money" },
      { id: "result", kind: "money" },
    ],
    rows: breakdown(entries, "channel", spec.range).map((r) => ({
      id: r.key,
      cells: {
        channel: r.key === UNALLOCATED ? line("unallocated") : text("channel", r.key),
        income: r.incomeCents,
        expense: r.expenseCents,
        result: r.resultCents,
      },
    })),
    totals: { channel: line("total"), ...breakdownTotals(entries, spec.range) },
    outside: outsideCity(spec, src, (label, own) => ({
      channel: label,
      ...breakdownTotals(own, spec.range),
    })),
    notes: notesOf("cashBasis", spec.city !== "all" && "cityOnlyAllocated"),
  };
}

// ── Ads: what the channels and the contractors' campaigns cost and brought ──

/** Figures added up. Spend is null only when none of them has any entered. */
export function addAdFigures(rows: readonly AdFigures[]): AdFigures {
  const spent = rows.filter((r) => r.spendCents !== null);
  const days = rows.flatMap((r) => (r.spendThrough === null ? [] : [r.spendThrough])).sort();
  const count = (pick: (r: AdFigures) => number) => rows.reduce((n, r) => n + pick(r), 0);
  return {
    spendCents: spent.length > 0 ? sumCents(spent.map((r) => r.spendCents!)) : null,
    spendThrough: days.at(-1) ?? null,
    leads: count((r) => r.leads),
    quotes: count((r) => r.quotes),
    orders: count((r) => r.orders),
    revenueCents: sumCents(rows.map((r) => r.revenueCents)),
  };
}

/** Cost per lead in whole centavos; null without leads or without spend entered. */
export function costPerLeadCents(spendCents: number | null, leads: number): number | null {
  return spendCents !== null && leads > 0 ? roundCents(spendCents / leads) : null;
}

const cacOf = (f: AdFigures) => cacCents({ spendCents: f.spendCents, paid: f.orders });

/**
 * The earliest day after which some of the rows have no spend entered, while the
 * period goes on: the orders of those days have no spend against them, so a CAC
 * looks lower than it is. Today is not over, so it is never missed.
 */
export function lateSpend(rows: readonly AdFigures[], { to }: Period, today: string): string | null {
  const yesterday = dayBefore(today);
  const expected = to < yesterday ? to : yesterday;
  return (
    rows
      .flatMap((r) => (r.spendThrough !== null && r.spendThrough < expected ? [r.spendThrough] : []))
      .sort()[0] ?? null
  );
}

function adNotes(spec: ReportSpec, src: ReportSources, rows: readonly AdFigures[]): ReportNote[] {
  const late = lateSpend(rows, spec.range, src.today);
  return [
    ...(late === null ? [] : [{ id: "spendLate" as const, date: late }]),
    ...notesOf(rows.some((r) => r.orders < MIN_N && cacOf(r) !== null) && "fewData"),
  ];
}

/** The order of the rows, as Metrics → «Каналы». */
const adChannels: readonly MetricsChannelId[] = [
  "metaWhatsapp",
  "instagramBot",
  "googleAds",
  "googleMaps",
  "referrals",
  "aiAssistants",
  "partnersB2b",
  "other",
];

/**
 * Каналы: реклама и CAC. For one city the spend of the campaigns of every city
 * belongs to no city, so while a channel has any its CAC and ROAS are not known
 * (docs/BACKEND.md §11.1), and neither are the totals'.
 */
function adsReport(spec: ReportSpec, src: ReportSources): Report {
  const all = adChannels.map((channel) => {
    const own = src.channels.filter((c) => c.channel === channel);
    return {
      channel,
      ...addAdFigures(own.filter((c) => spec.city === "all" || c.cityId === spec.city)),
      shared:
        spec.city !== "all" &&
        own.some((c) => c.cityId === null && c.spendCents !== null && c.spendCents > 0),
    };
  });
  const shown = all.filter(
    (r) => r.shared || r.spendCents !== null || r.leads + r.quotes + r.orders > 0 || r.revenueCents > 0,
  );
  const cells = (f: AdFigures & { shared: boolean }) => ({
    spend: f.spendCents,
    leads: f.leads,
    quotes: f.quotes,
    orders: f.orders,
    revenue: f.revenueCents,
    cac: f.shared ? null : cacOf(f),
    roas: f.shared ? null : roas(f.revenueCents, f.spendCents),
  });
  const shared = shown.some((r) => r.shared);
  return {
    spec,
    columns: [
      { id: "channel", kind: "text" },
      { id: "spend", kind: "money" },
      { id: "leads", kind: "count" },
      { id: "quotes", kind: "count" },
      { id: "orders", kind: "count" },
      { id: "revenue", kind: "money" },
      { id: "cac", kind: "money" },
      { id: "roas", kind: "ratio" },
    ],
    rows: shown.map((r) => ({
      id: r.channel,
      cells: { channel: text("adChannel", r.channel), ...cells(r) },
    })),
    totals: { channel: line("total"), ...cells({ ...addAdFigures(shown), shared }) },
    notes: [
      ...notesOf("agreedAmount", shared && "sharedSpend"),
      ...adNotes(
        spec,
        src,
        shown.filter((r) => !r.shared),
      ),
      ...notesOf(src.adWeekOnly === true && "adWeekOnly"),
    ],
  };
}

/**
 * The ads contractors' campaigns, each under the contractor who runs it. A
 * campaign of every city stands in each city's report, with all its results, as
 * in the contractor panel (S-25): its CAC stands against its whole spend.
 */
function contractorsReport(spec: ReportSpec, src: ReportSources): Report {
  const rows = src.campaigns
    .filter((c) => spec.city === "all" || c.cityId === null || c.cityId === spec.city)
    // A closed campaign with nothing in these days says nothing about them.
    .filter((c) => c.status !== "closed" || c.spendCents !== null || c.leads + c.quotes + c.orders > 0);
  const cells = (f: AdFigures) => ({
    spend: f.spendCents,
    leads: f.leads,
    costPerLead: costPerLeadCents(f.spendCents, f.leads),
    orders: f.orders,
    revenue: f.revenueCents,
    cac: cacOf(f),
  });
  return {
    spec,
    columns: [
      { id: "contractor", kind: "text" },
      { id: "campaign", kind: "text" },
      { id: "channel", kind: "text" },
      { id: "city", kind: "text" },
      { id: "status", kind: "text" },
      { id: "spend", kind: "money" },
      { id: "leads", kind: "count" },
      { id: "costPerLead", kind: "money" },
      { id: "orders", kind: "count" },
      { id: "revenue", kind: "money" },
      { id: "cac", kind: "money" },
    ],
    rows: rows.map((c) => ({
      id: c.code,
      cells: {
        contractor: localized(c.contractor),
        campaign: { ns: "raw", value: `${c.code} · ${c.name}` },
        channel: text("campaignChannel", c.channel),
        city: text("city", c.cityId ?? "all"),
        status: text("status", c.status),
        ...cells(c),
      },
    })),
    totals: { contractor: line("total"), ...cells(addAdFigures(rows)) },
    notes: [
      ...notesOf("contractorsOnly", "agreedAmount", spec.city !== "all" && "campaignCity"),
      ...adNotes(
        spec,
        src,
        rows.filter((c) => c.status === "active"),
      ),
      ...notesOf(src.adWeekOnly === true && "adWeekOnly"),
    ],
  };
}

// ── Installers ──

/**
 * Мастера. Orders and revenue are those of the orders paid in the period on whose
 * team the person is (as Team), so an order of two installers stands in both rows
 * and once in the total. «Выплачено» is the P&L's payout expense of the person;
 * «Начислено» is the accrued amount of Finance → Выплаты, kept per calendar month
 * and for all cities together, so it shows for whole months only.
 *
 * A month's payout for work in several cities is one expense of no city, and no
 * rule divides it. One city's report shows it whole on a line of its own, outside
 * the total: the cities' totals and these lines, counted once, are the total of
 * «Все города», as in the P&L by city.
 */
function installersReport(spec: ReportSpec, src: ReportSources, detail: ReportDetail): Report {
  const paid = detail.installerOrders ? paidOrdersIn(spec.range, spec.city, src.orders) : [];
  const accrued =
    spec.city === "all" && isWholeMonths(spec.range, src.today)
      ? src.payouts.filter((p) => p.period.from >= spec.range.from && p.period.from <= spec.range.to)
      : null;
  const payouts = src.ledger.filter(
    (e) => e.type === "expense" && e.category === "payouts" && e.personId && inPeriod(e, spec.range),
  );
  const paidOut = entriesIn(spec.city, payouts);
  const noCity = spec.city === "all" ? [] : payouts.filter((e) => !e.cityId);
  const teamOf = (personId: string) => {
    const own = new Set(src.team.filter((m) => m.personId === personId).map((m) => m.orderNumber));
    return paid.filter((o) => own.has(o.number));
  };
  const people = src.people.map((person) => ({
    person,
    orders: teamOf(person.id),
    accrued: accrued?.filter((p) => p.personId === person.id) ?? [],
    paidOut: paidOut.filter((e) => e.personId === person.id),
    noCity: noCity.filter((e) => e.personId === person.id),
  }));
  const rows = people
    .filter((r) => r.orders.length + r.accrued.length + r.paidOut.length > 0)
    .sort((a, b) => amountOf(b.orders) - amountOf(a.orders));
  const inTeams = new Set(src.team.map((m) => m.orderNumber));
  const withTeam = paid.filter((o) => inTeams.has(o.number));
  const cells = (
    orders: readonly Order[],
    due: readonly Payout[],
    out: readonly LedgerEntry[],
  ): Record<string, Cell> => ({
    ...(detail.installerOrders && { orders: orders.length, revenue: amountOf(orders) }),
    ...(accrued && { accrued: sumCents(due.map((p) => p.accruedCents)) }),
    paidOut: sumCents(out.map((e) => e.amountCents)),
  });
  return {
    spec,
    columns: [
      { id: "person", kind: "text" },
      ...(detail.installerOrders
        ? [{ id: "orders", kind: "count" } as const, { id: "revenue", kind: "money" } as const]
        : []),
      ...(accrued ? [{ id: "accrued", kind: "money" } as const] : []),
      { id: "paidOut", kind: "money" },
    ],
    rows: [
      ...rows.map((r) => ({
        id: r.person.id,
        cells: {
          person: localized(r.person.displayName),
          ...cells(r.orders, r.accrued, r.paidOut),
          // Money did go to them, only not for this city alone: not R$ 0,00.
          ...(r.paidOut.length === 0 && r.noCity.length > 0 && { paidOut: null }),
        },
      })),
      ...people
        .filter((r) => r.noCity.length > 0)
        .map((r) => ({
          id: `${r.person.id}-no-city`,
          cells: {
            person: { ns: "payNoCity" as const, person: r.person.displayName },
            paidOut: sumCents(r.noCity.map((e) => e.amountCents)),
          },
        })),
    ],
    totals: { person: line("total"), ...cells(withTeam, accrued ?? [], paidOut) },
    notes: notesOf(
      detail.installerOrders && "agreedAmount",
      rows.reduce((n, r) => n + r.orders.length, 0) > withTeam.length && "sharedOrders",
      withTeam.length < paid.length && "noInstaller",
      "paidOut",
      noCity.length > 0 && "payNoCity",
      accrued === null && "accruedMonths",
    ),
  };
}

/** Builds the report the screen previews and exports, with what its reader may see. */
export function buildReport(spec: ReportSpec, src: ReportSources, detail: ReportDetail): Report {
  switch (spec.type) {
    case "pnl":
      return pnlReport(spec, src);
    case "orders":
      return ordersReport(spec, src, detail);
    case "channels":
      return channelsReport(spec, src);
    case "ads":
      return adsReport(spec, src);
    case "contractors":
      return contractorsReport(spec, src);
    case "installers":
      return installersReport(spec, src, detail);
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

/** 6.7 → "6,7": one decimal with a comma, as money, so the sheet reads a number. */
export function ratioText(value: number): string {
  return value.toFixed(1).replace(".", ",");
}

function csvValue(kind: ColumnKind, cell: Cell, labels: ReportCsvLabels): CsvValue {
  if (cell === null || cell === undefined) return "";
  if (kind === "money" && typeof cell === "number") return csvMoney(cell);
  if (kind === "count" && typeof cell === "number") return csvCount(cell);
  if (kind === "ratio" && typeof cell === "number") return ratioText(cell);
  if (kind === "date" && typeof cell === "string") return labels.date(cell);
  if (typeof cell === "object") return labels.text(cell);
  return String(cell);
}

/**
 * The previewed table as CSV through the shared writer (src/lib/csv.ts):
 * header, rows, the totals line, then what it leaves out. Money as plain decimals («4870,00»),
 * so the sheet can sum it; text cells are escaped against formulas.
 */
export function reportCsv(report: Report, labels: ReportCsvLabels): string {
  const encode = (cells: Record<string, Cell>) =>
    report.columns.map((c) => csvValue(c.kind, cells[c.id] ?? null, labels));
  return toCsv([
    report.columns.map((c) => labels.column(c.id)),
    ...report.rows.map((r) => encode(r.cells)),
    encode(report.totals),
    ...(report.outside ?? []).map((r) => encode(r.cells)),
  ]);
}

/** e.g. casa-prumo-pnl-2026-11-30-2026-12-06-all.csv */
export function reportFileName(
  { type, range, city }: Pick<ReportSpec, "type" | "range" | "city">,
  extension: "csv" | "pdf" = "csv",
): string {
  return `casa-prumo-${type}-${range.from}-${range.to}-${city}.${extension}`;
}
