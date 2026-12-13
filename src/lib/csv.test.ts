import { describe, expect, it } from "vitest";
import { csvAmount, csvCell, toCsv } from "./csv";

describe("csv", () => {
  it("writes centavos with a decimal comma, integer math only", () => {
    expect(csvAmount(35_000)).toBe("350,00");
    expect(csvAmount(123_456)).toBe("1234,56");
    expect(csvAmount(5)).toBe("0,05");
    expect(csvAmount(-16_000)).toBe("-160,00");
    expect(() => csvAmount(1.5)).toThrow();
  });

  it("neutralises formulas but keeps plain numbers", () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("+55 47")).toBe("'+55 47");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("-160,00")).toBe("-160,00");
    expect(csvCell("-abc")).toBe("'-abc");
  });

  it("quotes separators and starts with a BOM, CRLF lines", () => {
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(
      toCsv([
        ["A", "B"],
        ["1", "x;y"],
      ]),
    ).toBe('﻿A;B\r\n1;"x;y"\r\n');
  });
});
