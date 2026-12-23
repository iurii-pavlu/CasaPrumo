import { describe, expect, it } from "vitest";
import { formatCnpj, isValidCnpj, normalizeCnpj } from "./cnpj";

describe("CNPJ", () => {
  it("accepts numeric CNPJs with the right check digits, typed with or without dots", () => {
    for (const cnpj of ["11.222.333/0001-81", "11444777000161", " 00.000.000/0001-91 "])
      expect(isValidCnpj(normalizeCnpj(cnpj))).toBe(true);
  });

  it("accepts the alphanumeric CNPJ of IN RFB 2.229/2024 (the Receita's own example)", () => {
    expect(normalizeCnpj("12.abc.345/01de-35")).toBe("12ABC34501DE35");
    expect(isValidCnpj("12ABC34501DE35")).toBe(true);
    expect(formatCnpj("12ABC34501DE35")).toBe("12.ABC.345/01DE-35");
  });

  it("refuses a wrong check digit, a wrong length, letters in the check digits and repeated digits", () => {
    for (const cnpj of [
      "11222333000182",
      "12ABC34501DE34",
      "1122233300018",
      "112223330001811",
      "12ABC34501DEAB",
      "00000000000000",
      "11111111111111",
      "",
    ])
      expect(isValidCnpj(cnpj)).toBe(false);
  });

  it("formats 14 characters as 00.000.000/0000-00", () => {
    expect(formatCnpj("11222333000181")).toBe("11.222.333/0001-81");
  });
});
