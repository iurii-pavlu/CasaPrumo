import { describe, expect, it } from "vitest";
import { isTestDeployment } from "./deployment";

describe("isTestDeployment", () => {
  it("is the database on Vercel only", () => {
    expect(isTestDeployment({ VERCEL: "1", CP_DATA_SOURCE: "db" })).toBe(true);
    expect(isTestDeployment({ VERCEL: "1", CP_DATA_SOURCE: " DB " })).toBe(true);
  });

  it("is not the server, a PC or the Vercel demo", () => {
    expect(isTestDeployment({ CP_DATA_SOURCE: "db" })).toBe(false);
    expect(isTestDeployment({ VERCEL: "1", CP_DATA_SOURCE: "demo" })).toBe(false);
    expect(isTestDeployment({ VERCEL: "1" })).toBe(false);
    expect(isTestDeployment({ VERCEL: "0", CP_DATA_SOURCE: "db" })).toBe(false);
  });
});
