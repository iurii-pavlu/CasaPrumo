import { describe, expect, it } from "vitest";
import {
  changedPlaceFields,
  mapsSearchUrl,
  mapsTarget,
  parsePlace,
  parsePlaceForm,
  PLACE_MAX,
  placeLine,
} from "./client-place";

const point = { lat: -26.918912, lng: -49.066145 };
const form = {
  address: "  Rua XV de   Novembro, 100 ",
  condo: "",
  district: " Centro",
  accessStatus: "pending" as const,
  point: "-26.918912, -49.066145",
};
const place = {
  address: "Rua XV de Novembro, 100",
  condo: null,
  district: "Centro",
  accessStatus: "pending" as const,
  point,
};

describe("where a client is (MAP-1)", () => {
  it("trims the texts, keeps an empty field as nothing", () => {
    expect(parsePlaceForm(form)).toEqual({ ok: true, value: place });
    expect(parsePlaceForm({ address: " ", condo: "", district: "", accessStatus: null, point: "" })).toEqual({
      ok: true,
      value: { address: null, condo: null, district: null, accessStatus: null, point: null },
    });
  });

  it("names every wrong field at once", () => {
    const long = "x".repeat(PLACE_MAX.condo + 1);
    expect(parsePlaceForm({ ...form, condo: long, point: "somewhere" })).toEqual({
      ok: false,
      errors: { condo: "long", point: "invalid" },
    });
  });

  it("the server checks the point again and rounds it", () => {
    const texts = { address: null, condo: null, district: null, accessStatus: null };
    expect(parsePlace({ ...texts, point: { lat: 10, lng: 10 } })).toEqual({
      ok: false,
      errors: { point: "outside" },
    });
    expect(parsePlace({ ...texts, point: "-26.9, -49.0" })).toMatchObject({ ok: false });
    expect(parsePlace({ ...texts, point: { lat: -26.91891249, lng: -49.0661451 } })).toEqual({
      ok: true,
      value: { ...texts, point },
    });
  });

  it("knows only the three states of the building's access", () => {
    const rest = { address: null, condo: null, district: null, point: null };
    for (const accessStatus of ["cleared", "pending", "house"])
      expect(parsePlace({ ...rest, accessStatus })).toEqual({ ok: true, value: { ...rest, accessStatus } });
    expect(parsePlace({ ...rest, accessStatus: "open" })).toEqual({
      ok: false,
      errors: { accessStatus: "unknown" },
    });
  });

  it("says which fields changed", () => {
    expect(changedPlaceFields(place, { ...place, point: { ...point } })).toEqual([]);
    expect(changedPlaceFields(place, { ...place, accessStatus: "cleared" })).toEqual(["accessStatus"]);
    expect(changedPlaceFields(place, { ...place, condo: "Ed. Mar Azul", point: null })).toEqual([
      "condo",
      "point",
    ]);
  });

  it("tells Google Maps the point, else the street, never the flat", () => {
    const condo = "Ed. Mar Azul, apto 1204";
    expect(mapsTarget({ ...place, condo }, "Blumenau")).toBe("-26.918912,-49.066145");
    expect(mapsTarget({ ...place, condo, point: null }, "Blumenau")).toBe(
      "Rua XV de Novembro, 100, Centro, Blumenau, SC",
    );
    expect(mapsTarget({ condo }, "Balneário Camboriú")).toBe("Ed. Mar Azul, Balneário Camboriú, SC");
    expect(mapsTarget({ condo: "Res. Casa Branca, bloco 2" }, "Blumenau")).toBe(
      "Res. Casa Branca, bloco 2, Blumenau, SC",
    );
    // A district alone is no place to drive to.
    expect(mapsTarget({ district: "Centro" }, "Blumenau")).toBeNull();
    expect(mapsSearchUrl({ address: " " }, "Blumenau")).toBeNull();
    expect(mapsSearchUrl(place, "Blumenau")).toBe(
      "https://www.google.com/maps/search/?api=1&query=-26.918912%2C-49.066145",
    );
  });

  it("writes the building and the street on one line", () => {
    expect(placeLine({ condo: "Ed. Mar Azul, apto 1204", address: "Rua 1500, 320" })).toBe(
      "Ed. Mar Azul, apto 1204 · Rua 1500, 320",
    );
    expect(placeLine({ condo: null, address: "Rua 1500, 320" })).toBe("Rua 1500, 320");
    expect(placeLine({ condo: null, address: null })).toBe("");
  });
});
