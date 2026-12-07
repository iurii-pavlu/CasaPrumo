import { describe, expect, it } from "vitest";
import { deltaTone, maskPhone, maskSecret, smallN, scoreBand, sortRows } from "./logic";

describe("sortRows", () => {
  const rows = [
    { name: "Instagram", leads: 9 },
    { name: "Google", leads: null },
    { name: "Индикация", leads: 3 },
    { name: "Ads", leads: 9 },
  ];

  it("sorts numbers both ways and keeps ties in original order", () => {
    expect(sortRows(rows, (r) => r.leads, "desc").map((r) => r.name)).toEqual([
      "Instagram",
      "Ads",
      "Индикация",
      "Google",
    ]);
    expect(sortRows(rows, (r) => r.leads, "asc").map((r) => r.name)).toEqual([
      "Индикация",
      "Instagram",
      "Ads",
      "Google",
    ]);
  });

  it("sorts text with locale rules and does not mutate the input", () => {
    const copy = [...rows];
    expect(sortRows(rows, (r) => r.name, "asc")[0].name).toBe("Ads");
    expect(rows).toEqual(copy);
  });
});

describe("smallN", () => {
  it("rounds the percentage and greys below min_n", () => {
    expect(smallN(5, 14, 20)).toEqual({ percent: 36, belowMinN: true });
    expect(smallN(15, 49, 20)).toEqual({ percent: 31, belowMinN: false });
  });
  it("has no percentage without a denominator", () => {
    expect(smallN(0, 0, 10)).toEqual({ percent: null, belowMinN: true });
  });
});

describe("masking", () => {
  it("masks phones like the mockups", () => {
    expect(maskPhone("+5547991232218")).toBe("+55 47 9····-2218");
  });
  it("masks secrets to the last four characters", () => {
    expect(maskSecret("sk-demo-000000a91f")).toBe("••••a91f");
  });
});

describe("deltaTone", () => {
  it("respects the good direction", () => {
    expect(deltaTone(3, "up")).toBe("good");
    expect(deltaTone(3, "down")).toBe("bad");
    expect(deltaTone(-2, "down")).toBe("good");
    expect(deltaTone(0, "up")).toBe("neutral");
  });
});

describe("scoreBand", () => {
  it("colours the Goals mockup scores", () => {
    expect(scoreBand(1)).toBe("good");
    expect(scoreBand(0.64)).toBe("onTrack");
    expect(scoreBand(0.33)).toBe("mid");
    expect(scoreBand(0.15)).toBe("low");
  });
});
