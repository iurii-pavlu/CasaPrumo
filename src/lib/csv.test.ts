import { describe, expect, it } from "vitest";
import { csvAmount, csvCell, csvMoney, toCsv } from "./csv";

describe("csv", () => {
  it("writes centavos with a decimal comma, integer math only", () => {
    expect(csvAmount(35_000)).toBe("350,00");
    expect(csvAmount(123_456)).toBe("1234,56");
    expect(csvAmount(5)).toBe("0,05");
    expect(csvAmount(-5)).toBe("-0,05");
    expect(csvAmount(-16_000)).toBe("-160,00");
    expect(() => csvAmount(1.5)).toThrow();
    expect(() => csvAmount(Number.NaN)).toThrow();
  });

  it("neutralises every text cell that starts like a formula", () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("=A1;B1")).toBe('"\'=A1;B1"');
    expect(csvCell("+55 47")).toBe("'+55 47");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("-abc")).toBe("'-abc");
    // Text is never trusted to be a number, even when it looks like one.
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("-160,00")).toBe("'-160,00");
    expect(csvCell("\t=1+1")).toBe("'\t=1+1");
    expect(csvCell("\r=1+1")).toBe('"\'\r=1+1"');
  });

  it("leaves ordinary text alone and quotes separators, quotes and line breaks", () => {
    expect(csvCell("R$ 530")).toBe("R$ 530");
    expect(csvCell("#0145")).toBe("#0145");
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
  });

  it("writes money cells as bare numbers, negative ones included", () => {
    expect(toCsv([["Valor"], [csvMoney(-16_000)], [csvMoney(35_000)]])).toBe(
      "﻿Valor\r\n-160,00\r\n350,00\r\n",
    );
    expect(() => toCsv([[{ money: "=1+1" }]])).toThrow(/Not a CSV amount/);
  });

  it("starts with a BOM and uses semicolons and CRLF", () => {
    expect(
      toCsv([
        ["A", "B"],
        ["1", "x;y"],
      ]),
    ).toBe('﻿A;B\r\n1;"x;y"\r\n');
  });
});
