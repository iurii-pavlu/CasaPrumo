import { describe, expect, it } from "vitest";
import { checkQuery, normalizeQuery, ReportingError } from "./run-sql";

describe("agent queries are one SELECT (B-41a)", () => {
  it("drops leading comments and a trailing semicolon", () => {
    expect(normalizeQuery("  -- why\n/* note */ select 1 ;  ")).toBe("select 1");
    expect(normalizeQuery("-- only a comment")).toBeNull();
    expect(normalizeQuery("/* unclosed select 1")).toBeNull();
  });

  it("takes SELECT and WITH, refuses anything else", () => {
    expect(checkQuery("SELECT 1")).toBe("SELECT 1");
    expect(checkQuery("with x as (select 1) select * from x")).toContain("with x");
    for (const bad of [
      "",
      "delete from reporting.v_orders",
      "set role casaprumo_app",
      "selectx 1",
      "explain select 1",
    ])
      expect(() => checkQuery(bad)).toThrow(ReportingError);
    expect(() => checkQuery(`select '${"x".repeat(10_001)}'`)).toThrow(/longer/);
  });
});
