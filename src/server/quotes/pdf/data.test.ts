import { describe, expect, it } from "vitest";
import { QuoteError } from "../errors";
import { quotePdfData, type QuotePdfSource } from "./data";

const dates = { issuedOn: "2026-12-15", validUntil: "2026-12-22" };

function source(
  quote: Partial<QuotePdfSource["quote"]> = {},
  lines?: QuotePdfSource["lines"],
): QuotePdfSource {
  return {
    quote: {
      id: "q1",
      orderId: "o1",
      priceStepId: "s1",
      modifiers: { highCeiling: true, porcelainPoints: 0, urgent: false },
      subtotalCents: 86_000,
      modifiersCents: 25_800,
      minimumTopUpCents: 0,
      travelFeeCents: 6_000,
      totalCents: 117_800,
      targetOk: true,
      sentAt: null,
      validUntil: null,
      response: null,
      respondedAt: null,
      refusalReason: null,
      pdfFileId: null,
      clientMessage: null,
      followUp: true,
      createdBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      ...quote,
    },
    orderNumber: 151,
    clientName: "Fernanda",
    cityName: "Blumenau",
    company: { tradeName: "Casa Prumo" },
    lines: lines ?? [
      { namePt: "Instalação de luminária", note: "sala", qty: 3, unitPriceCents: 18_000 },
      { namePt: "Suporte de TV", note: null, qty: 1, unitPriceCents: 32_000 },
    ],
  };
}

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof QuoteError ? error.code : String(error);
  }
  return null;
};

describe("quote PDF content from the stored quote (B-16)", () => {
  it("takes every amount as stored and names the extras in PT-BR", () => {
    const data = quotePdfData(source(), dates);
    expect(data.orderNumber).toBe("#0151");
    expect(data.lines).toEqual([
      { description: "Instalação de luminária, sala", qty: 3, unitPriceCents: 18_000, sumCents: 54_000 },
      { description: "Suporte de TV", qty: 1, unitPriceCents: 32_000, sumCents: 32_000 },
    ]);
    expect(data.extras).toEqual(["pé-direito acima de 3,2 m"]);
    expect([data.subtotalCents, data.modifiersCents, data.travelFeeCents, data.totalCents]).toEqual([
      86_000, 25_800, 6_000, 117_800,
    ]);
  });

  it("stops when the stored amounts do not add up to the centavo", () => {
    expect(codeOf(() => quotePdfData(source({ subtotalCents: 86_001, totalCents: 117_801 }), dates))).toBe(
      "QUOTE_TOTALS_MISMATCH",
    );
    expect(codeOf(() => quotePdfData(source({ totalCents: 117_799 }), dates))).toBe("QUOTE_TOTALS_MISMATCH");
    expect(codeOf(() => quotePdfData(source({ modifiers: {}, modifiersCents: 25_800 }), dates))).toBe(
      "QUOTE_TOTALS_MISMATCH",
    );
    expect(
      codeOf(() =>
        quotePdfData(source({}, [{ namePt: "X", note: null, qty: 0, unitPriceCents: 86_000 }]), dates),
      ),
    ).toBe("QUOTE_TOTALS_MISMATCH");
    expect(codeOf(() => quotePdfData(source({ travelFeeCents: -1, totalCents: 111_799 }), dates))).toBe(
      "QUOTE_TOTALS_MISMATCH",
    );
  });

  it("a line sold by area and a washing service are marked for the page (B-50)", () => {
    const data = quotePdfData(
      source({ modifiers: {}, subtotalCents: 176_000, modifiersCents: 0, totalCents: 182_000 }, [
        { namePt: "Suporte de TV", note: null, qty: 1, unitPriceCents: 32_000, unit: "piece" },
        {
          namePt: "Lavagem de fachada com alta pressão",
          note: null,
          qty: 120,
          unitPriceCents: 1_200,
          unit: "square_meter",
          work: "washing",
        },
      ]),
      dates,
    );
    expect(data.lines[0]).not.toHaveProperty("perSquareMeter");
    expect(data.lines[1]).toMatchObject({ qty: 120, sumCents: 144_000, perSquareMeter: true });
    expect(data.washing).toBe(true);
    expect(quotePdfData(source(), dates)).not.toHaveProperty("washing");
  });

  it("a minimum order is a line of its own, and washing alone names no ceiling or porcelain (B-50)", () => {
    const wash = {
      namePt: "Lavagem de muro",
      note: null,
      qty: 30,
      unitPriceCents: 600,
      unit: "square_meter" as const,
      work: "washing" as const,
    };
    const stored = {
      modifiers: { highCeiling: true, porcelainPoints: 2, urgent: true },
      subtotalCents: 18_000,
      modifiersCents: 4_500,
      minimumTopUpCents: 2_500,
      totalCents: 31_000,
    };
    const data = quotePdfData(source(stored, [wash]), dates);
    expect(data.minimum).toEqual({ topUpCents: 2_500, orderCents: 25_000 });
    expect(data.extras).toEqual(["atendimento urgente"]);
    // The top-up is part of the total, and only washing explains it.
    expect(codeOf(() => quotePdfData(source({ ...stored, minimumTopUpCents: 2_499 }, [wash]), dates))).toBe(
      "QUOTE_TOTALS_MISMATCH",
    );
    expect(codeOf(() => quotePdfData(source({ minimumTopUpCents: 1_000, totalCents: 118_800 }), dates))).toBe(
      "QUOTE_TOTALS_MISMATCH",
    );
    expect(quotePdfData(source(), dates)).not.toHaveProperty("minimum");
  });

  it("a quote with no services has nothing to send", () => {
    expect(codeOf(() => quotePdfData(source({}, []), dates))).toBe("QUOTE_EMPTY");
  });
});
