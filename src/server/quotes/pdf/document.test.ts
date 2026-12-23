import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { QuotePdfData } from "./data";
import { companyLines, formatCnpj, summaryRows } from "./document";
import { quotePdfFileName, renderQuotePdf } from "./render";
import { pdfPageCount, pdfTextLines } from "./testing";
import { toWinAnsi } from "./win-ansi";

/** Invented data (LGPD), amounts as the quote engine stores them. */
const sample: QuotePdfData = {
  quoteId: "0193f1a0-0000-7000-8000-000000000001",
  orderNumber: "#0151",
  issuedOn: "2026-12-15",
  validUntil: "2026-12-22",
  clientName: "Fernanda",
  cityName: "Blumenau",
  company: { tradeName: "Casa Prumo", city: "Blumenau, SC" },
  lines: [
    { description: "Instalação de luminária, sala", qty: 3, unitPriceCents: 18_000, sumCents: 54_000 },
    { description: "Suporte de TV até 65″", qty: 1, unitPriceCents: 32_000, sumCents: 32_000 },
  ],
  subtotalCents: 86_000,
  extras: ["pé-direito acima de 3,2 m", "furação em porcelanato (2 pontos)"],
  modifiersCents: 41_800,
  travelFeeCents: 6_000,
  totalCents: 133_800,
};

describe("quote PDF document (B-16)", () => {
  it("typed text is brought into the PDF font's letters", () => {
    expect(toWinAnsi("Suporte de TV até 65″ — 2× ação “sala” €")).toBe(
      'Suporte de TV até 65" — 2× ação “sala” €',
    );
    expect(toWinAnsi("Ştefan → 3,2 m 😀")).toBe("Stefan -> 3,2 m ?");
  });

  it("renders one A4 page a client reads in PT-BR, with the stored amounts", async () => {
    const bytes = await renderQuotePdf(sample);
    expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-");
    expect(pdfPageCount(bytes)).toBe(1);
    // Kept for people to open: the CI artifact of the unit tests (B-16 "sample PDF").
    mkdirSync("test-results/pdf", { recursive: true });
    writeFileSync("test-results/pdf/quote-sample.pdf", bytes);
    expect(pdfTextLines(bytes)).toMatchSnapshot();
  });

  it("washing prints m², the price per m² and no «instalação» in the payment line (B-50)", async () => {
    const lines = pdfTextLines(
      await renderQuotePdf({
        ...sample,
        lines: [
          {
            description: "Lavagem de piso externo com alta pressão",
            qty: 999,
            unitPriceCents: 1_440,
            sumCents: 1_438_560,
            perSquareMeter: true,
          },
        ],
        subtotalCents: 1_438_560,
        extras: [],
        modifiersCents: 0,
        travelFeeCents: 0,
        totalCents: 1_438_560,
        washing: true,
      }),
    );
    // The page's words in order; react-pdf may write "999 m²" as two runs.
    expect(lines.join(" ").replace(/\s+/g, " ")).toContain("alta pressão 999 m² R$ 14,40/m² R$ 14.385,60");
    expect(lines).toContain("Pagamento via Pix após a conclusão do serviço.");
    expect(lines).not.toContain("Pagamento via Pix após a instalação.");
  });

  it("the extras, subtotal and travel rows carry the stored centavos", () => {
    expect(summaryRows(sample)).toEqual([
      ["Subtotal dos serviços", "R$ 860,00"],
      ["Adicionais: pé-direito acima de 3,2 m; furação em porcelanato (2 pontos)", "R$ 418,00"],
      ["Deslocamento", "R$ 60,00"],
    ]);
    expect(summaryRows({ ...sample, extras: [], modifiersCents: 0, travelFeeCents: 0 })).toEqual([
      ["Subtotal dos serviços", "R$ 860,00"],
      ["Deslocamento", "Grátis"],
    ]);
  });

  it("the minimum order has its own row, naming the minimum (B-50)", () => {
    const minimum = { topUpCents: 7_000, orderCents: 25_000 };
    expect(summaryRows({ ...sample, extras: [], modifiersCents: 0, minimum })).toEqual([
      ["Subtotal dos serviços", "R$ 860,00"],
      ["Complemento do pedido mínimo (R$ 250,00)", "R$ 70,00"],
      ["Deslocamento", "R$ 60,00"],
    ]);
  });

  it("company lines print only what the owner set; a CNPJ is formatted", () => {
    expect(companyLines(sample.company)).toEqual(["Blumenau, SC"]);
    expect(
      companyLines({
        tradeName: "Casa Prumo",
        legalName: "Casa Prumo Instalações Ltda",
        cnpj: "12345678000190",
        phone: "(47) 90000-0000",
        email: "contato@casaprumo.example",
        city: "Blumenau, SC",
      }),
    ).toEqual([
      "Casa Prumo Instalações Ltda",
      "CNPJ 12.345.678/0001-90",
      "(47) 90000-0000 · contato@casaprumo.example",
      "Blumenau, SC",
    ]);
    expect(formatCnpj("12345678000190")).toBe("12.345.678/0001-90");
  });

  it("a long quote flows onto more pages with the table header and footer on each", async () => {
    const lines = Array.from({ length: 45 }, (_, i) => ({
      description: `Instalação de prateleira ${i + 1}`,
      qty: 1,
      unitPriceCents: 10_000,
      sumCents: 10_000,
    }));
    const bytes = await renderQuotePdf({
      ...sample,
      lines,
      subtotalCents: 450_000,
      extras: [],
      modifiersCents: 0,
      travelFeeCents: 0,
      totalCents: 450_000,
    });
    const pages = pdfPageCount(bytes);
    expect(pages).toBeGreaterThan(1);
    const text = pdfTextLines(bytes);
    expect(text.filter((l) => l === "SERVIÇO")).toHaveLength(pages);
    expect(text).toContain(`Página ${pages} de ${pages}`);
    expect(text).toContain("R$ 4.500,00");
  });

  it("file name has no accents or spaces", () => {
    expect(quotePdfFileName("#0151")).toBe("Orcamento-Casa-Prumo-0151.pdf");
  });
});
