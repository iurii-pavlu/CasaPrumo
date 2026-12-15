import { createElement, type ReactElement } from "react";
import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import type { QuotePdfData } from "./data";
import { QuotePdfDocument } from "./document";
import { toWinAnsi } from "./win-ansi";

/** Every text a person typed, in the PDF font's letters (see win-ansi.ts). */
function printable(data: QuotePdfData): QuotePdfData {
  const company = Object.fromEntries(
    Object.entries(data.company).map(([k, v]) => [k, typeof v === "string" ? toWinAnsi(v) : v]),
  ) as QuotePdfData["company"];
  return {
    ...data,
    clientName: toWinAnsi(data.clientName),
    cityName: toWinAnsi(data.cityName),
    company,
    lines: data.lines.map((l) => ({ ...l, description: toWinAnsi(l.description) })),
    extras: data.extras.map(toWinAnsi),
  };
}

/** The quote PDF's bytes. */
export async function renderQuotePdf(data: QuotePdfData): Promise<Uint8Array> {
  const element = createElement(QuotePdfDocument, {
    data: printable(data),
  }) as unknown as ReactElement<DocumentProps>;
  return new Uint8Array(await renderToBuffer(element));
}

/** "Orcamento-Casa-Prumo-0151.pdf": no accents or spaces, safe in a download header on every phone. */
export function quotePdfFileName(orderNumber: string): string {
  return `Orcamento-Casa-Prumo-${orderNumber.replace(/\D/g, "")}.pdf`;
}
