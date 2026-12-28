/**
 * Reads the CSV that Meta Ads Manager or Google Ads exports (C-04), or the
 * same file saved again by a Brazilian or Russian Excel. Pure: the browser
 * reads the file and sends only campaign, day and figures to the server.
 *
 * Money must not be guessed. A cell that can be read two ways (01/12, 1.234
 * with no other amount to tell the decimal mark) is a problem, one problem
 * stops the import, and amounts in another currency are refused.
 */
import { isCalendarDay } from "@/features/finance/opening-cash";
import {
  EARLIEST_SPEND_DAY,
  MAX_SPEND_COUNT,
  MAX_SPEND_DAY_CENTS,
  type CsvChannel,
  type SpendEntry,
  type SpendFigures,
} from "./ad-spend";
import type { CampaignRef } from "./campaign-logic";

/** An export of ten campaigns over a year is far below this. */
export const MAX_CSV_BYTES = 2_000_000;

/** What a column of the file may hold; the first three are required. */
export const csvFields = ["campaign", "day", "spend", "impressions", "clicks", "conversations"] as const;
export type CsvField = (typeof csvFields)[number];
export const requiredCsvFields: readonly CsvField[] = ["campaign", "day", "spend"];

/** Field → the header as the file has it; null = the file has no such column. */
export type CsvColumns = Record<CsvField, string | null>;

export interface CsvTable {
  delimiter: string;
  headers: string[];
  /** The rows under the header, with their line in the file. */
  rows: { line: number; cells: string[] }[];
}

/** The file's text: UTF-8, the UTF-16 of Google's «Excel .csv», or the older Windows encoding. */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** RFC 4180: quoted cells may hold the separator, a doubled quote or a line break. */
function splitCells(text: string, delimiter: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== "")) rows.push({ line: start, cells: cells.map((c) => c.trim()) });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") line += 1;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n") {
      endRow();
      start = line;
    } else if (ch !== "\r") cell += ch;
  }
  endRow();
  return rows;
}

const filled = (cells: readonly string[]) => cells.filter((c) => c !== "").length;

/**
 * The table of the file; null when there is none. Google puts a title and the
 * period above the header, so the header is the first row with at least three
 * cells; the separator is the one that gives that row the most cells (the
 * comma last, because it is also a decimal mark).
 */
export function parseCsvTable(text: string): CsvTable | null {
  let best: CsvTable | null = null;
  for (const delimiter of [";", "\t", ","]) {
    const all = splitCells(text.replace(/^\uFEFF/, ""), delimiter);
    const at = all.findIndex((r) => filled(r.cells) >= requiredCsvFields.length);
    if (at < 0) continue;
    const headers = all[at]!.cells;
    if (!best || filled(headers) > filled(best.headers))
      best = { delimiter, headers, rows: all.slice(at + 1) };
  }
  return best;
}

/** "Valor usado (BRL)" → "valor usado". */
const plain = (header: string) =>
  header
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\([A-Z]{3}\)/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Known headers in English, Portuguese and Russian, the preferred one first. */
const knownHeaders: Record<CsvField, readonly string[]> = {
  campaign: ["Campaign name", "Campaign", "Nome da campanha", "Campanha", "Название кампании", "Кампания"],
  day: ["Day", "Dia", "День", "Reporting starts", "Início dos relatórios", "Дата начала отчетности"],
  spend: ["Amount spent", "Valor usado", "Valor gasto", "Сумма затрат", "Cost", "Custo", "Расходы"],
  impressions: ["Impressions", "Impr.", "Impressões", "Показы"],
  clicks: [
    "Link clicks",
    "Cliques no link",
    "Клики по ссылке",
    "Clicks (all)",
    "Cliques (todos)",
    "Клики (все)",
    "Clicks",
    "Cliques",
    "Клики",
  ],
  conversations: ["Messaging conversations started", "Conversas por mensagem iniciadas", "Начатые переписки"],
};
/** The first day of a period, used as the day when the row covers that day only. */
const periodStarts = ["Reporting starts", "Início dos relatórios", "Дата начала отчетности"].map(plain);
const periodEnds = [
  "Reporting ends",
  "Término dos relatórios",
  "Encerramento dos relatórios",
  "Дата окончания отчетности",
].map(plain);
const currencyHeaders = ["Currency code", "Currency", "Código da moeda", "Moeda", "Код валюты", "Валюта"].map(
  plain,
);

/** The columns of a file: those of the last import when the file has them all, else the known names. */
export function detectColumns(headers: readonly string[], remembered: CsvColumns | null): CsvColumns {
  if (
    remembered &&
    csvFields.every((f) =>
      remembered[f] === null ? !requiredCsvFields.includes(f) : headers.includes(remembered[f]),
    )
  )
    return remembered;
  const find = (field: CsvField) => {
    for (const name of knownHeaders[field].map(plain)) {
      const header = headers.find((h) => h !== "" && plain(h) === name);
      if (header !== undefined) return header;
    }
    return null;
  };
  return Object.fromEntries(csvFields.map((f) => [f, find(f)])) as CsvColumns;
}

/** Stored or sent columns that are not what this version writes count as none. */
export function parseCsvColumns(value: unknown): CsvColumns | null {
  if (typeof value !== "object" || value === null) return null;
  const given = value as Record<string, unknown>;
  const columns = {} as CsvColumns;
  for (const field of csvFields) {
    const header = given[field] ?? null;
    if (header === null) {
      if (requiredCsvFields.includes(field)) return null;
      columns[field] = null;
    } else if (typeof header === "string" && header.length > 0 && header.length <= 200)
      columns[field] = header;
    else return null;
  }
  return columns;
}

/** One line of the file that can be saved. */
export interface CsvLine extends SpendFigures {
  line: number;
  /** The campaign's name on the platform. */
  name: string;
  date: string;
}

/**
 * Why a line stops the import: `day`, `amount` and `count` are cells that
 * cannot be read or can be read two ways; `period` is a row that covers
 * several days, an export without the breakdown by day.
 */
export interface CsvProblem {
  line: number;
  kind: "day" | "period" | "future" | "amount" | "range" | "count";
  text: string;
}

export interface CsvSpend {
  lines: CsvLine[];
  problems: CsvProblem[];
  /** Total rows of the export, left out. */
  totals: number;
  /** The file's currency when it is not the real; nothing may be imported then. */
  currency: string | null;
  /** False when the file names no currency: the amounts are taken as reais, and the screen says so. */
  currencyNamed: boolean;
}

/** "--" is Google's empty cell. */
const isBlank = (cell: string) => /^-*$/.test(cell);

/** A digit cell without the currency sign and spaces. */
const bare = (cell: string) => cell.replace(/R\$|BRL/gi, "").replace(/\s/g, "");

type Mark = "," | ".";

/**
 * The decimal mark of the amounts: the last separator with one or two digits
 * after it, or the other one than a separator that repeats. Null when no
 * amount tells; "mixed" when they disagree.
 */
export function decimalMark(cells: readonly string[]): Mark | "mixed" | null {
  let found: Mark | null = null;
  for (const cell of cells.map(bare)) {
    const last = Math.max(cell.lastIndexOf(","), cell.lastIndexOf("."));
    if (last < 0) continue;
    const mark = cell[last] as Mark;
    const other: Mark = mark === "," ? "." : ",";
    const digits = cell.length - last - 1;
    const mine: Mark | null =
      digits === 1 || digits === 2
        ? mark
        : cell.includes(other)
          ? mark
          : cell.indexOf(mark) < last
            ? other
            : null;
    if (mine === null) continue;
    if (found !== null && found !== mine) return "mixed";
    found = mine;
  }
  return found;
}

/** "1.234,50" with "," → 123450; null when it is not an amount with at most two decimals. */
export function parseCsvAmount(cell: string, mark: Mark | "mixed" | null): number | null {
  const text = bare(cell);
  if (/^\d+$/.test(text)) {
    const cents = Number(text) * 100;
    return Number.isSafeInteger(cents) ? cents : null;
  }
  if (mark === null || mark === "mixed") return null;
  const [whole, decimals = "", ...rest] = text.split(mark);
  const grouped = mark === "," ? /^\d{1,3}(\.\d{3})+$/ : /^\d{1,3}(,\d{3})+$/;
  if (rest.length > 0 || !whole || !/^\d{0,2}$/.test(decimals)) return null;
  if (!/^\d+$/.test(whole) && !grouped.test(whole)) return null;
  const cents = Number(whole.replace(/[.,]/g, "")) * 100 + Number(decimals.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** "1.250", "1,250", "3.00" → a whole number; blank → null; undefined when it is something else. */
function parseCsvCount(cell: string): number | null | undefined {
  if (isBlank(cell)) return null;
  const text = cell.replace(/\s/g, "");
  let digits: string;
  if (/^\d{1,3}([.,]\d{3})+$/.test(text)) digits = text.replace(/[.,]/g, "");
  else if (/^\d+([.,]0{1,2})?$/.test(text)) digits = text.replace(/[.,]0+$/, "");
  else return undefined;
  const value = Number(digits);
  return value <= MAX_SPEND_COUNT ? value : undefined;
}

/**
 * A day as an ISO date. Both platforms write 2026-12-06. 06/12/2026 is read
 * day first and only in a file with semicolons, as Excel saves it in Brazil;
 * with commas it may be the American 6 December or 12 June. 06.12.2026 is
 * Russian and has one meaning.
 */
function parseCsvDay(cell: string, delimiter: string): string | null {
  let iso = cell;
  const local = /^(\d{2})([./])(\d{2})\2(\d{4})$/.exec(cell);
  if (local) {
    if (local[2] === "/" && delimiter !== ";") return null;
    iso = `${local[4]}-${local[3]}-${local[1]}`;
  }
  return isCalendarDay(iso) && iso >= EARLIEST_SPEND_DAY ? iso : null;
}

const TOTAL = /^(total|totais|итого|всего)(\s|:|$)/i;

/** Every line of the file under the chosen columns, checked against `today` (São Paulo). */
export function readCsvSpend(table: CsvTable, columns: CsvColumns, today: string): CsvSpend {
  const at = (header: string | null) => (header === null ? -1 : table.headers.indexOf(header));
  const index = Object.fromEntries(csvFields.map((f) => [f, at(columns[f])])) as Record<CsvField, number>;
  const cellOf = (cells: readonly string[], i: number) => (i < 0 ? "" : (cells[i] ?? ""));
  const plainHeaders = table.headers.map(plain);
  const endAt = plainHeaders.findIndex((h) => periodEnds.includes(h));
  const isPeriod = columns.day !== null && periodStarts.includes(plain(columns.day));
  const currencyAt = plainHeaders.findIndex((h) => currencyHeaders.includes(h));

  const result: CsvSpend = { lines: [], problems: [], totals: 0, currency: null, currencyNamed: false };
  const inHeader = /\(([A-Z]{3})\)/.exec(columns.spend ?? "")?.[1];
  if (inHeader && inHeader !== "BRL") result.currency = inHeader;
  // Google's «Cost» has no currency in its name, and the currency column is optional there.
  let unnamed = 0;

  const data = table.rows.filter(({ cells }) => {
    const name = cellOf(cells, index.campaign);
    const total =
      isBlank(name) || (TOTAL.test(name) && parseCsvDay(cellOf(cells, index.day), table.delimiter) === null);
    if (total) result.totals += 1;
    return !total;
  });
  const mark = decimalMark(data.map(({ cells }) => cellOf(cells, index.spend)));

  for (const { line, cells } of data) {
    const currency = cellOf(cells, currencyAt).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) unnamed += 1;
    else if (currency !== "BRL") result.currency ??= currency;

    const dayCell = cellOf(cells, index.day);
    const date = parseCsvDay(dayCell, table.delimiter);
    const spendCell = cellOf(cells, index.spend);
    // A day without a delivery has an empty amount in both exports.
    const spendCents = isBlank(spendCell) ? 0 : parseCsvAmount(spendCell, mark);
    const end = isPeriod ? cellOf(cells, endAt) : dayCell;
    const problem = (kind: CsvProblem["kind"], text: string) => result.problems.push({ line, kind, text });
    if (date === null) problem("day", dayCell);
    else if (end !== dayCell) problem("period", `${dayCell} – ${end}`);
    else if (date > today) problem("future", dayCell);
    if (spendCents === null) problem("amount", spendCell);
    else if (spendCents > MAX_SPEND_DAY_CENTS) problem("range", spendCell);
    const count = (field: "impressions" | "clicks" | "conversations") => {
      const cell = cellOf(cells, index[field]);
      const value = parseCsvCount(cell);
      if (value === undefined) problem("count", cell);
      return value ?? null;
    };
    const counts = {
      impressions: count("impressions"),
      clicks: count("clicks"),
      conversations: count("conversations"),
    };
    if (date === null || spendCents === null) continue;
    result.lines.push({ line, name: cellOf(cells, index.campaign), date, spendCents, ...counts });
  }
  result.currencyNamed = inHeader !== undefined || (data.length > 0 && unnamed === 0);
  return result;
}

/**
 * The campaigns of the channel whose code stands in a platform's campaign name
 * as a word («IG05 Cortineiro»); a code without digits only in brackets, as it
 * may be an ordinary word.
 */
export function campaignsNamed<T extends CampaignRef>(
  name: string,
  campaigns: readonly T[],
  channel: CsvChannel,
): T[] {
  const words = new Set(name.toUpperCase().split(/[^A-Z0-9]+/));
  return campaigns.filter(
    (c) =>
      c.channel === channel &&
      (/\d/.test(c.code) ? words.has(c.code) : name.toUpperCase().includes(`(${c.code})`)),
  );
}

/**
 * The panel's campaign behind a platform's campaign name: its code in the
 * name, else the same name. Null when none or several fit.
 */
export function suggestCampaign<T extends CampaignRef>(
  name: string,
  campaigns: readonly T[],
  channel: CsvChannel,
): T | null {
  const byCode = campaignsNamed(name, campaigns, channel);
  if (byCode.length > 0) return byCode.length === 1 ? byCode[0]! : null;
  const same = campaigns.filter(
    (c) => c.channel === channel && c.name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  return same.length === 1 ? same[0]! : null;
}

/** One campaign of the file and what it adds up to. */
export interface CsvCampaign {
  name: string;
  days: number;
  spendCents: number;
}

export function csvCampaigns(lines: readonly CsvLine[]): CsvCampaign[] {
  const byName = new Map<string, { days: Set<string>; spendCents: number }>();
  for (const l of lines) {
    const row = byName.get(l.name) ?? { days: new Set<string>(), spendCents: 0 };
    row.days.add(l.date);
    row.spendCents += l.spendCents;
    byName.set(l.name, row);
  }
  return [...byName].map(([name, r]) => ({ name, days: r.days.size, spendCents: r.spendCents }));
}

const sumOrNull = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/**
 * The campaign-days to save. Lines of the same campaign and day are added up:
 * an export by ad set or by ad, or two platform campaigns with one code.
 * Names without a campaign (`assigned` null) are left out.
 */
export function entriesOf(
  lines: readonly Omit<CsvLine, "line">[],
  assigned: ReadonlyMap<string, string | null>,
): SpendEntry[] {
  const byKey = new Map<string, SpendEntry>();
  for (const l of lines) {
    const campaignId = assigned.get(l.name);
    if (!campaignId) continue;
    const key = `${campaignId} ${l.date}`;
    const before = byKey.get(key);
    byKey.set(key, {
      campaignId,
      date: l.date,
      spendCents: (before?.spendCents ?? 0) + l.spendCents,
      impressions: before ? sumOrNull(before.impressions, l.impressions) : l.impressions,
      clicks: before ? sumOrNull(before.clicks, l.clicks) : l.clicks,
      conversations: before ? sumOrNull(before.conversations, l.conversations) : l.conversations,
    });
  }
  return [...byKey.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.campaignId.localeCompare(b.campaignId),
  );
}
