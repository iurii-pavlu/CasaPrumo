import { describe, expect, it } from "vitest";
import { diffLegal, legalDraftFrom, parseLegalDraft, type LegalDraft } from "./legal-logic";

const blank: LegalDraft = { tradeName: "", legalName: "", cnpj: "", phone: "", email: "", city: "" };

describe("legal data of Settings → Компания (B-48a)", () => {
  it("keeps only the trade name when everything else is empty (no CNPJ yet)", () => {
    expect(parseLegalDraft({ ...blank, tradeName: "  Casa   Prumo " })).toEqual({
      ok: true,
      value: { tradeName: "Casa Prumo" },
    });
  });

  it("stores the CNPJ without dots and the e-mail in lower case", () => {
    const parsed = parseLegalDraft({
      tradeName: "Casa Prumo",
      legalName: "Casa Prumo Instalações Ltda",
      cnpj: "11.222.333/0001-81",
      phone: "+55 47 99999-0000",
      email: "Contato@CasaPrumo.com.br",
      city: "Blumenau, SC",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        tradeName: "Casa Prumo",
        legalName: "Casa Prumo Instalações Ltda",
        cnpj: "11222333000181",
        phone: "+55 47 99999-0000",
        email: "contato@casaprumo.com.br",
        city: "Blumenau, SC",
      },
    });
  });

  it("names every wrong field at once", () => {
    expect(
      parseLegalDraft({ ...blank, cnpj: "11.222.333/0001-82", email: "contato", city: "x".repeat(81) }),
    ).toEqual({
      ok: false,
      errors: { tradeName: "required", cnpj: "cnpj", email: "email", city: "tooLong" },
    });
  });

  it("shows the saved data back in the form and lists changes as printed", () => {
    const before = { tradeName: "Casa Prumo", city: "Blumenau, SC" };
    const after = { tradeName: "Casa Prumo", cnpj: "11222333000181", city: "Blumenau, SC" };
    expect(legalDraftFrom(after)).toEqual({
      ...blank,
      tradeName: "Casa Prumo",
      cnpj: "11.222.333/0001-81",
      city: "Blumenau, SC",
    });
    expect(diffLegal(before, after)).toEqual([{ field: "cnpj", from: null, to: "11.222.333/0001-81" }]);
    expect(diffLegal(after, before)).toEqual([{ field: "cnpj", from: "11.222.333/0001-81", to: null }]);
    expect(diffLegal(before, { ...before })).toEqual([]);
  });
});
