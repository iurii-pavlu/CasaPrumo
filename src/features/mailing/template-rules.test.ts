import { describe, expect, it } from "vitest";
import { mailingTemplates } from "@/demo/mailing";
import {
  parseTemplateDraft,
  templateVariables,
  unknownVariables,
  type TemplateDraft,
} from "./template-rules";

const draft = (over: Partial<TemplateDraft> = {}): TemplateDraft => ({
  code: "natal",
  nameRu: " Рождество ",
  namePt: "Natal",
  purposeRu: "",
  purposePt: "Todos com consentimento",
  body: "Olá, {nome}!  Feliz Natal da Casa Prumo: {promo}.\r\n\r\n\r\nAté breve!",
  promo: "10% de desconto",
  ...over,
});

describe("template rules (B-35b)", () => {
  it("cleans and accepts a valid template", () => {
    const parsed = parseTemplateDraft(draft());
    expect(parsed).toEqual({
      ok: true,
      value: {
        code: "NATAL",
        nameRu: "Рождество",
        namePt: "Natal",
        purposeRu: null,
        purposePt: "Todos com consentimento",
        body: "Olá, {nome}! Feliz Natal da Casa Prumo: {promo}.\n\nAté breve!",
        promo: "10% de desconto",
        variables: ["nome", "promo"],
      },
    });
  });

  it("accepts every demo template as it is", () => {
    for (const tpl of mailingTemplates) {
      const parsed = parseTemplateDraft({
        code: tpl.code,
        nameRu: tpl.name.ru,
        namePt: tpl.name["pt-BR"],
        purposeRu: tpl.purpose.ru,
        purposePt: tpl.purpose["pt-BR"],
        body: tpl.body,
        promo: tpl.promo ?? "",
      });
      expect(parsed.ok).toBe(true);
    }
  });

  it("drops the offer when the text does not use it", () => {
    const parsed = parseTemplateDraft(draft({ body: "Olá, {nome}! Feliz Natal!" }));
    expect(parsed.ok && parsed.value.promo).toBeNull();
  });

  it("names each problem", () => {
    const parsed = parseTemplateDraft(
      draft({ code: "na tal", nameRu: "", namePt: "x".repeat(61), body: "Oi {cliente}, {nome}!", promo: "" }),
    );
    expect(parsed).toEqual({
      ok: false,
      problems: { code: "codeFormat", nameRu: "required", namePt: "tooLong", body: "unknownVariable" },
    });
    expect(parseTemplateDraft(draft({ promo: " " }))).toEqual({ ok: false, problems: { promo: "required" } });
    expect(parseTemplateDraft(draft({ body: "Oi {nome}" }))).toEqual({
      ok: false,
      problems: { body: "tooShort" },
    });
    expect(parseTemplateDraft(draft({ body: "x".repeat(1001) }))).toEqual({
      ok: false,
      problems: { body: "tooLong" },
    });
    expect(parseTemplateDraft(draft({ code: "" }))).toEqual({ ok: false, problems: { code: "required" } });
  });

  it("lists the variables of a body", () => {
    expect(templateVariables("{nome} {promo} {nome} {x}")).toEqual(["nome", "promo", "x"]);
    expect(unknownVariables("{nome} {Nome} {valor}")).toEqual(["Nome", "valor"]);
  });
});
