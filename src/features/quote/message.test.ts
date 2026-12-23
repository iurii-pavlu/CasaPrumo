import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/format";
import { messageNamesTotal, quoteMessagePt, quoteWorksPt, waMeLink, withPdfLink } from "./message";

describe("quote message (B-17b)", () => {
  it("greets by the first name and names the items and the total", () => {
    const text = quoteMessagePt(
      "Patrícia Souza",
      [{ phrase: "a TV" }, { phrase: "a cortina" }],
      53_000,
      "quarta às 9h",
    );
    expect(text).toMatch(/^Olá, Patrícia! /);
    expect(text).toContain("instalar a TV e a cortina: ");
    expect(messageNamesTotal(text, 53_000)).toBe(true);
  });

  it("says what is washed, alone and beside an installation (B-50)", () => {
    const facade = { phrase: "a fachada da casa", washing: true };
    const wall = { phrase: "o muro", washing: true };
    const tv = { phrase: "a TV com cabos embutidos" };
    const blind = { phrase: "a persiana rolô" };
    expect(quoteWorksPt([facade])).toBe("lavar a fachada da casa com alta pressão");
    expect(quoteWorksPt([facade, wall])).toBe("lavar a fachada da casa e o muro com alta pressão");
    // Installed first, whatever the order of the lines.
    expect(quoteWorksPt([facade, tv, wall, blind])).toBe(
      "instalar a TV com cabos embutidos e a persiana rolô e lavar a fachada da casa e o muro com alta pressão",
    );
    expect(quoteWorksPt([tv, blind])).toBe("instalar a TV com cabos embutidos e a persiana rolô");
    const text = quoteMessagePt("Ana", [facade], 144_000, "quarta às 9h");
    expect(text).toMatch(/^Olá, Ana! Segue o orçamento da Casa Prumo para lavar a fachada da casa com alta/);
    expect(text).not.toContain("instalar");
  });

  it("an edited message must name the same total, whatever the spaces", () => {
    const total = formatMoney(123_450);
    expect(messageNamesTotal(`Fica ${total.replace(/\s/g, " ")} no total`, 123_450)).toBe(true);
    expect(messageNamesTotal("Fica R$ 1.234,00 no total", 123_450)).toBe(false);
    expect(messageNamesTotal(`Fica ${formatMoney(1_530_00)}`, 530_00)).toBe(false);
  });

  it("puts the PDF link last and builds the wa.me link from the digits", () => {
    const text = withPdfLink("Olá!  \n", "https://example.test/q/abc");
    expect(text).toBe("Olá!\n\nhttps://example.test/q/abc");
    const link = waMeLink("+55 47 90000-4410", text);
    expect(link).toBe(`https://wa.me/5547900004410?text=${encodeURIComponent(text)}`);
    expect(new URL(link).searchParams.get("text")).toBe(text);
    expect(() => waMeLink("", "x")).toThrow();
  });
});
