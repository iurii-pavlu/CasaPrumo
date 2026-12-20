import { describe, expect, it } from "vitest";
import { navItems } from "./nav-items";

const ids = (items: ReturnType<typeof navItems>) => items.map((i) => i.id);

describe("dock entries", () => {
  it("follow the role's defaults in the demo", () => {
    expect(ids(navItems("contractor", ["content"]))).toEqual(["partner-panel", "goals", "social"]);
    expect(ids(navItems("contractor", ["ads"]))).toEqual(["partner-panel", "goals"]);
  });

  it("follow the stored matrix for a signed-in person (B-12c)", () => {
    expect(ids(navItems("contractor", ["content"], ["partner-panel", "social"]))).toEqual([
      "partner-panel",
      "social",
    ]);
    expect(ids(navItems("manager", [], ["orders", "jobs"]))).toEqual(["orders", "jobs"]);
    expect(ids(navItems("accountant", [], []))).toEqual([]);
  });
});
