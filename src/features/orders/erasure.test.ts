import { describe, expect, it } from "vitest";
import { nameConfirmed } from "./erasure";

describe("the typed name of an erasure (C-30)", () => {
  it("ignores case and extra spaces, nothing else", () => {
    expect(nameConfirmed("João Silva", "  joão   SILVA ")).toBe(true);
    // The same letters typed as «a» plus a combining tilde.
    expect(nameConfirmed("João", "Joa\u0303o")).toBe(true);
    expect(nameConfirmed("João Silva", "João")).toBe(false);
    expect(nameConfirmed("João", "Joao")).toBe(false);
    expect(nameConfirmed("João", "")).toBe(false);
    expect(nameConfirmed(" ", " ")).toBe(false);
  });
});
