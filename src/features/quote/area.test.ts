import { describe, expect, it } from "vitest";
import { parseArea } from "./area";

describe("area of a line sold by m² (B-50)", () => {
  it("takes whole metres and rounds part of a metre up", () => {
    expect(parseArea("120")).toBe(120);
    expect(parseArea(" 999 ")).toBe(999);
    expect(parseArea("12,5")).toBe(13);
    expect(parseArea("12.01")).toBe(13);
    expect(parseArea("12,")).toBe(12);
    expect(parseArea("0,5")).toBe(1);
  });

  it("never reads a thousands separator or a typo as another area", () => {
    expect(parseArea("1.200")).toBe("invalid");
    expect(parseArea("-5")).toBe("invalid");
    expect(parseArea("12 m")).toBe("invalid");
    expect(parseArea("1000")).toBe("tooLarge");
    expect(parseArea("999,1")).toBe("tooLarge");
    expect(parseArea("")).toBe("empty");
    expect(parseArea("0")).toBe("empty");
  });
});
