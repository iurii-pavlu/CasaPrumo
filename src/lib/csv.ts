/**
 * CSV for exports that people open in Excel or Google Sheets in Brazil and
 * Russia: semicolon-separated, CRLF, UTF-8 with a BOM so accents and
 * Cyrillic survive. Text cells that start like a spreadsheet formula are
 * neutralised; money cells are written from integer centavos only.
 */

/**
 * One text cell: quoted when needed, and prefixed with an apostrophe when it
 * starts like a spreadsheet formula (=, +, -, @, tab, CR), so a value from a
 * client cannot run in Excel or Sheets.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Integer centavos as a plain decimal with a comma, e.g. 487_000 → "4870,00",
 * -1_750 → "-17,50". Built with integer arithmetic only and never passed
 * through `csvCell`, so a negative amount stays a number in the sheet.
 */
export function csvMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`Money must be integer cents, got ${cents}`);
  const abs = Math.abs(cents);
  const reais = Math.floor(abs / 100);
  const centavos = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${reais},${centavos}`;
}

/** A whole number cell (counts, tokens). */
export function csvInteger(value: number): string {
  if (!Number.isSafeInteger(value)) throw new Error(`Expected an integer, got ${value}`);
  return String(value);
}

/** Lines of already-encoded cells → the file, with BOM and a final CRLF. */
export function csvDocument(lines: readonly (readonly string[])[]): string {
  return `﻿${lines.map((cells) => cells.join(";")).join("\r\n")}\r\n`;
}
