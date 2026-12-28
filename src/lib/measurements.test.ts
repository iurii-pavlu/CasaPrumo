import { describe, expect, it } from "vitest";
import {
  defaultMeasurementTemplates,
  FIELD_KEY,
  fieldKeyFrom,
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  validField,
} from "./measurements";

describe("measurement templates (C-06)", () => {
  it("starts with a valid list for every job type, codes and names not repeated", () => {
    for (const type of measurementJobTypes) {
      const fields = defaultMeasurementTemplates[type];
      expect(fields.length, type).toBeGreaterThan(0);
      expect(fields.every(validField), type).toBe(true);
      for (const name of ["key", "labelRu", "labelPt"] as const)
        expect(new Set(fields.map((f) => f[name])).size, `${type} ${name}`).toBe(fields.length);
    }
  });

  it("makes a field's code from its Portuguese name", () => {
    expect(fieldKeyFrom("Largura do vão", new Set())).toBe("largura-do-vao");
    expect(fieldKeyFrom(" Nicho (gesso) nº 2 ", new Set())).toBe("nicho-gesso-n-2");
    expect(fieldKeyFrom("Окно", new Set())).toBe("campo");
    expect(fieldKeyFrom("Vão", new Set(["vao", "vao-2"]))).toBe("vao-3");
    const long = fieldKeyFrom("Distância entre a tomada e o centro da tela da televisão", new Set());
    expect(long.length).toBeLessThanOrEqual(MEASUREMENT_LIMITS.maxKey);
    expect(long).toMatch(FIELD_KEY);
  });

  it("refuses a field without a name, with spaces around it or with a wrong code", () => {
    const ok = defaultMeasurementTemplates.tv_mount[0];
    expect(validField(ok)).toBe(true);
    expect(validField({ ...ok, labelRu: "" })).toBe(false);
    expect(validField({ ...ok, labelPt: " Largura" })).toBe(false);
    expect(validField({ ...ok, labelPt: "x".repeat(MEASUREMENT_LIMITS.maxLabel + 1) })).toBe(false);
    expect(validField({ ...ok, key: "Largura" })).toBe(false);
  });
});
