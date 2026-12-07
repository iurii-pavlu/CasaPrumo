import { describe, expect, it } from "vitest";
import { isProduction } from "./env";

describe("isProduction", () => {
  it("is true only for production", () => {
    expect(isProduction("production")).toBe(true);
    expect(isProduction("development")).toBe(false);
    expect(isProduction(undefined)).toBe(false);
  });
});
