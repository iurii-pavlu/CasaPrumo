import { describe, expect, it } from "vitest";
import { demoViewer } from "./viewer";

describe("demo viewer", () => {
  it("picks the person of the role, with a contractor's work", () => {
    expect(demoViewer("owner")).toEqual({ role: "owner", personId: "owner", work: [] });
    expect(demoViewer("contractor")).toEqual({
      role: "contractor",
      personId: "contractor-ads",
      work: ["ads"],
    });
    expect(demoViewer("contractor", "contractor-content")).toEqual({
      role: "contractor",
      personId: "contractor-content",
      work: ["content"],
    });
  });

  it("never takes a person of another role", () => {
    expect(demoViewer("contractor", "owner").personId).toBe("contractor-ads");
    expect(demoViewer("contractor", "nobody").personId).toBe("contractor-ads");
    expect(demoViewer("manager", "contractor-content")).toEqual({
      role: "manager",
      personId: "manager",
      work: [],
    });
  });
});
