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
    expect(ids(navItems("manager", [], ["orders", "jobs"]))).toEqual(["home", "orders", "jobs"]);
    expect(ids(navItems("accountant", [], []))).toEqual([]);
  });

  it("start with Home, then Goals, for the owner and a manager only (H-01)", () => {
    expect(ids(navItems("owner")).slice(0, 2)).toEqual(["home", "goals"]);
    expect(ids(navItems("manager")).slice(0, 2)).toEqual(["home", "goals"]);
    for (const role of ["contractor", "accountant", "installer"] as const)
      expect(ids(navItems(role)), role).not.toContain("home");
    // A manager with every module taken away has nothing to sum up.
    expect(ids(navItems("manager", [], []))).toEqual([]);
  });
});
