import { describe, expect, it } from "vitest";
import { formatMoney, formatMoneyChange, formatMoneyWhole, minutesBetween, splitMinutes } from "./format";

describe("money formatting", () => {
  it("formats cents as BRL with cents", () => {
    expect(formatMoney(98_000)).toBe("R$ 980,00");
  });
  it("formats whole reais with thousands separator", () => {
    expect(formatMoneyWhole(843_000)).toBe("R$ 8.430");
    expect(formatMoneyWhole(1_250)).toBe("R$ 13");
    expect(formatMoneyWhole(-1_250)).toBe("-R$ 13");
    expect(formatMoneyWhole(-40)).toBe("R$ 0");
  });
  it("signs changes", () => {
    expect(formatMoneyChange(98_000)).toBe("+R$ 980");
    expect(formatMoneyChange(-5_000)).toBe("−R$ 50");
  });
});

describe("durations", () => {
  it("counts whole minutes and never goes negative", () => {
    const a = new Date("2026-12-07T12:02:00Z");
    const b = new Date("2026-12-07T14:12:30Z");
    expect(minutesBetween(a, b)).toBe(130);
    expect(minutesBetween(b, a)).toBe(0);
    expect(splitMinutes(130)).toEqual({ hours: 2, minutes: 10 });
  });
});
