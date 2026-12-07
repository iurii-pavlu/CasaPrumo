import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, readHexTokens, textPairs } from "./contrast";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const tokens: Record<string, string> = { ...readHexTokens(css), white: "#ffffff" };

describe("design tokens", () => {
  it("defines every token used by the contrast pairs", () => {
    for (const [fg, bg] of textPairs) {
      expect(tokens[fg], fg).toBeDefined();
      expect(tokens[bg], bg).toBeDefined();
    }
  });

  it.each(textPairs)("%s on %s meets WCAG AA (4.5:1)", (fg, bg) => {
    expect(contrastRatio(tokens[fg], tokens[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it("white text on the accent, success and shell colours meets AA", () => {
    for (const bg of ["accent", "success", "shell"]) {
      expect(contrastRatio("#ffffff", tokens[bg]), bg).toBeGreaterThanOrEqual(4.5);
    }
  });
});
