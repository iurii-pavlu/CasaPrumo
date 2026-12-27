import { describe, expect, it } from "vitest";
import { defaultFuelPolicy, type FuelSettings } from "@/lib/fuel";
import { fuelDraftFrom, nextVehicleId, parseFuelDraft, parseKmPerLitre } from "./fuel-logic";

const settings: FuelSettings = {
  origin: "Prefeitura de Blumenau",
  litreCents: { gasolina_comum: 579 },
  vehicles: [{ id: "car-1", name: "Fiat Strada", fuel: "gasolina_comum", kmPerLitreX10: 105, userId: "u1" }],
  policy: { ...defaultFuelPolicy },
};

describe("fuel settings form (B-49b)", () => {
  it("round-trips the setting through the draft", () => {
    const draft = fuelDraftFrom(settings);
    expect(draft.litre.gasolina_comum).toBe("5,79");
    expect(draft.litre.etanol).toBe("");
    expect(draft.vehicles[0]!.kmPerLitre).toBe("10,5");
    expect(parseFuelDraft(draft)).toEqual({ settings });
  });

  it("reads km per litre with one decimal within 1 to 50", () => {
    expect(parseKmPerLitre("10")).toBe(100);
    expect(parseKmPerLitre("10.5")).toBe(105);
    expect(parseKmPerLitre("0,5")).toBeNull();
    expect(parseKmPerLitre("51")).toBeNull();
    expect(parseKmPerLitre("10,55")).toBeNull();
  });

  it("names every wrong field", () => {
    const draft = fuelDraftFrom(settings);
    draft.origin = " ";
    draft.litre.etanol = "0";
    draft.vehicles.push({ id: "car-2", name: "", fuel: "etanol", kmPerLitre: "x", userId: "u1" });
    expect(parseFuelDraft(draft)).toEqual({
      errors: {
        origin: "required",
        "litre.etanol": "amount",
        "vehicles.1.name": "required",
        "vehicles.1.kmPerLitre": "kmPerLitre",
        "vehicles.1.userId": "twoCars",
      },
    });
  });

  it("gives a new car a code no other car has", () => {
    expect(nextVehicleId([{ id: "car-2" }])).toBe("car-3");
    expect(nextVehicleId([{ id: "car-1" }, { id: "car-3" }])).toBe("car-4");
    expect(nextVehicleId([])).toBe("car-1");
  });
});
