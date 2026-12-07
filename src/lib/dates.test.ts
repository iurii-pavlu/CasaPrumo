import { describe, expect, it } from "vitest";
import { formatClock, formatDate, formatDayParts } from "./dates";

describe("formatDayParts", () => {
  it("formats the demo day in Russian like the mockup header", () => {
    expect(formatDayParts("2026-12-07", "ru")).toEqual({ weekday: "Пн", date: "07/12" });
  });
  it("formats the demo day in Portuguese like the installer header", () => {
    expect(formatDayParts("2026-12-07", "pt-BR")).toEqual({ weekday: "seg", date: "07/12" });
  });
});

describe("formatClock", () => {
  it("shows São Paulo local time", () => {
    expect(formatClock("2026-12-07T12:02:00Z")).toBe("09:02");
  });
});

describe("formatDate", () => {
  it("formats DD/MM/YYYY", () => {
    expect(formatDate("2026-12-07")).toBe("07/12/2026");
  });
});
