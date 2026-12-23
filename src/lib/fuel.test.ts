import { describe, expect, it } from "vitest";
import { defaultFuelPolicy, orderFuelCost, tripCents, type FuelSettings, type Vehicle } from "./fuel";

const strada: Vehicle = {
  id: "strada",
  name: "Fiat Strada",
  fuel: "gasolina_comum",
  kmPerLitreX10: 100,
  userId: "a",
};
const gol: Vehicle = { id: "gol", name: "VW Gol", fuel: "etanol", kmPerLitreX10: 80, userId: "b" };
const settings: FuelSettings = {
  origin: "Prefeitura de Blumenau",
  litreCents: { gasolina_comum: 579, etanol: 419 },
  vehicles: [strada, gol],
  policy: { ...defaultFuelPolicy },
};

describe("fuel by distance (B-49)", () => {
  it("prices a round trip: 2 × km ÷ km/l × R$/l", () => {
    // Balneário Camboriú, 70 km one way: 140 km ÷ 10 km/l × R$ 5,79 = R$ 81,06.
    expect(tripCents(70_000, strada, 579)).toBe(8_106);
    // 12,4 km one way: 24,8 km ÷ 10 × 5,79 = 14,3592 → R$ 14,36.
    expect(tripCents(12_400, strada, 579)).toBe(1_436);
    // 10,5 km/l.
    expect(tripCents(10_000, { ...strada, kmPerLitreX10: 105 }, 579)).toBe(1_103);
  });

  it("one trip in the lead installer's car by default", () => {
    const cost = orderFuelCost({
      settings,
      oneWayM: 70_000,
      installers: [
        { userId: "b", orderShareBp: 4_000 },
        { userId: "a", orderShareBp: 6_000 },
      ],
      visits: 2,
    });
    expect(cost).toMatchObject({ kind: "distance", cents: 8_106, roundTripM: 140_000, trips: 1 });
  });

  it("follows the owner's policy when he picks per visit and each car", () => {
    const cost = orderFuelCost({
      settings: { ...settings, policy: { trips: "per_visit", cars: "each" } },
      oneWayM: 10_000,
      installers: [
        { userId: "a", orderShareBp: 5_000 },
        { userId: "b", orderShareBp: 5_000 },
      ],
      visits: 2,
    });
    // (20 km ÷ 10 × 5,79 = 11,58) + (20 km ÷ 8 × 4,19 = 10,475 → 10,48), twice.
    expect(cost).toMatchObject({ kind: "distance", cents: (1_158 + 1_048) * 2, trips: 2 });
  });

  it("says why when the trip cannot be priced", () => {
    const base = {
      settings,
      oneWayM: 10_000,
      installers: [{ userId: "a", orderShareBp: 10_000 }],
      visits: 1,
    };
    expect(orderFuelCost({ ...base, settings: null })).toEqual({ kind: "none", reason: "no_settings" });
    expect(orderFuelCost({ ...base, oneWayM: null })).toEqual({ kind: "none", reason: "no_distance" });
    expect(orderFuelCost({ ...base, installers: [] })).toEqual({ kind: "none", reason: "no_installer" });
    expect(orderFuelCost({ ...base, installers: [{ userId: "z", orderShareBp: 10_000 }] })).toEqual({
      kind: "none",
      reason: "no_vehicle",
    });
    expect(orderFuelCost({ ...base, settings: { ...settings, litreCents: { etanol: 419 } } })).toEqual({
      kind: "none",
      reason: "no_price",
    });
  });
});
