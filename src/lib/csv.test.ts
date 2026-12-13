import { describe, expect, it } from "vitest";
import { csvCell, csvDocument, csvInteger, csvMoney } from "./csv";

describe("csv helpers", () => {
  it("neutralises cells that start like a formula", () => {
    for (const v of ["=SUM(A1)", "+1", "-1", "@cmd", "\tx", "\rx"])
      expect(csvCell(v).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell("Ana; Ribeiro")).toBe('"Ana; Ribeiro"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it("writes money from integer centavos without floats or escaping", () => {
    expect(csvMoney(487_000)).toBe("4870,00");
    expect(csvMoney(-1_750)).toBe("-17,50");
    expect(csvMoney(5)).toBe("0,05");
    expect(csvMoney(0)).toBe("0,00");
    expect(() => csvMoney(1.5)).toThrow();
    expect(csvInteger(42)).toBe("42");
    expect(() => csvInteger(0.1)).toThrow();
  });

  it("joins with semicolons and CRLF behind a BOM", () => {
    expect(
      csvDocument([
        ["a", "b"],
        ["1", "2"],
      ]),
    ).toBe("﻿a;b\r\n1;2\r\n");
  });
});
