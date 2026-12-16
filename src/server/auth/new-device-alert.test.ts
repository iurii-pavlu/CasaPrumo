import { describe, expect, it } from "vitest";
import { newDeviceText } from "./new-device-alert";

describe("new-device message (B-09b)", () => {
  const event = {
    userId: "u1",
    name: "Maria Teste",
    role: "manager" as const,
    label: "Chrome · Windows",
    ip: "203.0.113.9",
    at: new Date("2026-12-15T23:05:00Z"),
  };

  it("names the person, role, São Paulo time, browser and address", () => {
    const ru = newDeviceText(event, "ru");
    expect(ru).toContain("Maria Teste (менеджер)");
    expect(ru).toContain("15.12, 20:05");
    expect(ru).toContain("Chrome · Windows, IP 203.0.113.9");
    expect(newDeviceText(event, "pt-BR")).toContain("Maria Teste (gerente), 15/12, 20:05");
  });

  it("says so when the browser is unknown and there is no address", () => {
    expect(newDeviceText({ ...event, label: "", ip: null }, "ru")).toContain("браузер не распознан.");
  });
});
