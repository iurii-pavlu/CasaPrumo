import { describe, expect, it } from "vitest";
import { isGeoPoint, parsePoint, pointText, samePoint } from "./geo";

const point = { lat: -26.918912, lng: -49.066145 };

describe("a point typed or pasted (MAP-1)", () => {
  it("reads coordinates as Google Maps copies them, and as people type them", () => {
    for (const text of [
      "-26.918912, -49.066145",
      "-26.918912,-49.066145",
      "(-26.918912, -49.066145)",
      "  -26.918912 -49.066145 ",
      "−26.918912, −49.066145",
      "-26,918912; -49,066145",
      "-26,918912, -49,066145",
      "-26,918912 -49,066145",
      "geo:-26.918912,-49.066145",
    ])
      expect(parsePoint(text), text).toEqual({ ok: true, point });
  });

  it("keeps six decimals and gives the same text back", () => {
    const long = parsePoint("-26.91891234567, -49.06614512345");
    expect(long).toEqual({ ok: true, point });
    expect(pointText(point)).toBe("-26.918912, -49.066145");
    expect(parsePoint(pointText(point))).toEqual({ ok: true, point });
  });

  it("an empty field is no point", () => {
    expect(parsePoint("   ")).toEqual({ ok: true, point: null });
  });

  it("takes the place from a Google Maps link, not where the map was scrolled to", () => {
    for (const link of [
      "https://www.google.com/maps/place/Rua+X/@-26.95,-49.10,15z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-26.918912!4d-49.066145!16s",
      "https://www.google.com/maps?q=-26.918912,-49.066145",
      "https://www.google.com/maps/search/?api=1&query=-26.918912%2C-49.066145",
      "https://www.google.com/maps/dir/?api=1&destination=-26.918912%2C-49.066145",
      "https://maps.google.com/?ll=-26.918912,-49.066145&z=17",
    ])
      expect(parsePoint(link), link).toEqual({ ok: true, point });
  });

  it("asks for the coordinates when a link does not hold the place", () => {
    for (const link of [
      "https://maps.app.goo.gl/AbCdEf123",
      "https://www.google.com/maps/@-26.918912,-49.066145,15z",
      "https://www.google.com/maps?q=Rua+XV+de+Novembro,+100",
    ])
      expect(parsePoint(link), link).toEqual({ ok: false, error: "link" });
  });

  it("refuses what is not a point, and a point outside Brazil", () => {
    for (const text of ["Rua XV de Novembro, 100", "-26.9189", "1, 2, 3", "-26,9189,-49,0661"])
      expect(parsePoint(text), text).toEqual({ ok: false, error: "invalid" });
    // Latitude and longitude swapped, the minus signs left out.
    for (const text of ["-49.066145, -26.918912", "26.918912, 49.066145"])
      expect(parsePoint(text), text).toEqual({ ok: false, error: "outside" });
  });

  it("checks a point that came from the browser", () => {
    expect(isGeoPoint(point)).toBe(true);
    for (const value of [null, {}, { lat: "-26.9", lng: -49 }, { lat: NaN, lng: -49 }, { lat: 0, lng: 0 }])
      expect(isGeoPoint(value)).toBe(false);
    expect(samePoint(point, { ...point })).toBe(true);
    expect(samePoint(point, null)).toBe(false);
    expect(samePoint(null, null)).toBe(true);
  });
});
