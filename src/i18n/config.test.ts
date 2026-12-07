import { describe, expect, it } from "vitest";
import { resolveLocale } from "./config";

describe("resolveLocale", () => {
  it("uses the remembered choice", () => {
    expect(resolveLocale("pt-BR")).toBe("pt-BR");
    expect(resolveLocale("ru")).toBe("ru");
  });
  it("defaults to Russian when nothing or something unknown is stored", () => {
    expect(resolveLocale(undefined)).toBe("ru");
    expect(resolveLocale("en")).toBe("ru");
  });
});
