/**
 * The one CSV writer for every export (Finance ledger, accountant package,
 * Reports journal): files people open in Excel or Google Sheets in Brazil and
 * Russia. Semicolon-separated, CRLF, UTF-8 with a BOM so accents and Cyrillic
 * survive. Text that starts like a formula is neutralised (CSV injection).
 */

/** Characters a spreadsheet may read as the start of a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One text cell: prefixed with an apostrophe when it starts like a spreadsheet
 * formula (=, +, -, @, tab, carriage return), so a value typed by a client, a
 * bank or a user cannot run in the spreadsheet, then quoted when it holds a
 * separator, a quote or a line break. Every text cell is treated this way,
 * even "-1": amounts go through {@link csvMoney} instead.
 */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A money cell, written as a bare number so the column stays summable. */
export interface CsvMoney {
  readonly money: string;
}

/** A CSV cell: text (neutralised) or money from {@link csvMoney}. */
export type CsvValue = string | CsvMoney;

/**
 * Integer centavos as a plain decimal with a comma, the way Brazilian Excel
 * reads numbers: 35_000 → "350,00", 123_456 → "1234,56", -5 → "-0,05".
 * Integer math only (docs/BACKEND.md §1).
 */
export function csvAmount(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`Money must be integer cents, got ${cents}`);
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

/** An amount cell: digits, an optional minus and a decimal comma only, never prefixed. */
export function csvMoney(cents: number): CsvMoney {
  return { money: csvAmount(cents) };
}

function writeCell(value: CsvValue): string {
  if (typeof value === "string") return csvCell(value);
  // Only what csvAmount produces may skip the formula guard.
  if (!/^-?\d+,\d{2}$/.test(value.money)) throw new Error(`Not a CSV amount: ${value.money}`);
  return value.money;
}

/** Rows to a CSV document (the first row is the header). */
export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return `﻿${rows.map((cells) => cells.map(writeCell).join(";")).join("\r\n")}\r\n`;
}

/** Starts a browser download of a CSV document. */
export function downloadCsv(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoke after the click is handled; revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
