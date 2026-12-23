import { describe, expect, it } from "vitest";
import { distanceReadOnly, kmText, mapsRouteUrl, parseKm } from "./travel-distance";

describe("order distance field (B-49b)", () => {
  it("is read-only for the manager once the order is paid, never for the owner", () => {
    expect(distanceReadOnly("manager", true)).toBe(true);
    expect(distanceReadOnly("manager", false)).toBe(false);
    expect(distanceReadOnly("owner", true)).toBe(false);
  });

  it("reads kilometres with a comma or a point, one decimal at most", () => {
    expect(parseKm("12,4")).toBe(12_400);
    expect(parseKm(" 70 ")).toBe(70_000);
    expect(parseKm("0.5")).toBe(500);
    expect(parseKm("")).toBeNull();
    expect(parseKm("12,45")).toBeUndefined();
    expect(parseKm("-3")).toBeUndefined();
    expect(parseKm("abc")).toBeUndefined();
    expect(parseKm("2001")).toBeUndefined();
  });

  it("shows km with one decimal in the screen's language", () => {
    expect(kmText(24_800, "ru")).toBe("24,8");
    expect(kmText(140_000, "pt-BR")).toBe("140,0");
  });

  it("links a free Google Maps route from the origin to the client", () => {
    const url = new URL(mapsRouteUrl("Prefeitura de Blumenau", "Rua XV, 100, Centro, Blumenau, SC"));
    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
    expect(url.searchParams.get("api")).toBe("1");
    expect(url.searchParams.get("origin")).toBe("Prefeitura de Blumenau");
    expect(url.searchParams.get("destination")).toBe("Rua XV, 100, Centro, Blumenau, SC");
    expect(new URL(mapsRouteUrl("X", null)).searchParams.has("destination")).toBe(false);
  });
});
