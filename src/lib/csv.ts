/**
 * CSV for exports that people open in Excel or Google Sheets in Brazil and
 * Russia: semicolon-separated, CRLF, UTF-8 with a BOM so accents and Cyrillic
 * survive. Values that start like a formula are neutralised (CSV injection).
 */

/**
 * One cell: quoted when needed, and prefixed with an apostrophe when it starts
 * like a spreadsheet formula (=, +, -, @), so a value typed by a client or a
 * bank cannot run in the spreadsheet. A plain number such as "-160,00" is
 * left as it is, so amounts stay numbers.
 */
export function csvCell(value: string): string {
  const plainNumber = /^-?\d+(,\d+)?$/.test(value);
  const safe = !plainNumber && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows to a CSV document (the first row is the header). */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return `﻿${rows.map((cells) => cells.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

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

/** Starts a browser download of a CSV document. */
export function downloadCsv(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
