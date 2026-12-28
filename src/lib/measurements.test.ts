import { describe, expect, it } from "vitest";
import {
  defaultMeasurementTemplates,
  FIELD_KEY,
  fieldKeyFrom,
  formatValue,
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  measurementUnits,
  parseTyped,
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

describe("a typed value in millimetres (C-08)", () => {
  const mm = (typed: string, unit: "mm" | "cm" | "m") => {
    const parsed = parseTyped(typed, unit);
    return parsed.ok ? [parsed.valueMm, parsed.rounded] : parsed.error;
  };

  it("reads a comma or a point in each unit", () => {
    expect(mm("185,5", "cm")).toEqual([1855, false]);
    expect(mm(" 185.5 ", "cm")).toEqual([1855, false]);
    expect(mm("2400", "mm")).toEqual([2400, false]);
    expect(mm("1.855", "m")).toEqual([1855, false]);
    expect(mm("5.", "cm")).toEqual([50, false]);
    expect(mm("0", "cm")).toEqual([0, false]);
  });

  it("rounds half a millimetre away from zero, by the digits and not by a float, and says so", () => {
    expect(mm("185,55", "cm")).toEqual([1856, true]);
    expect(mm("185,54", "cm")).toEqual([1855, true]);
    // 1.0005 * 1000 is 1000.4999… as a float.
    expect(mm("1.0005", "m")).toEqual([1001, true]);
    expect(mm("9.9996", "m")).toEqual([10_000, true]);
    expect(mm("2400,5", "mm")).toEqual([2401, true]);
    expect(mm("185,50", "cm")).toEqual([1855, false]);
  });

  it("lets a unit typed after the number win", () => {
    expect(parseTyped("1855 mm", "cm")).toEqual({ ok: true, valueMm: 1855, unit: "mm", rounded: false });
    expect(parseTyped("185,5см", "mm")).toEqual({ ok: true, valueMm: 1855, unit: "cm", rounded: false });
  });

  it("never guesses: thousands signs, two values run together, inches, nothing, too much", () => {
    expect(mm("1.855", "mm")).toBe("ambiguous");
    expect(mm("1,855", "cm")).toBe("ambiguous");
    // 85,5 cm from a tape set to metres.
    expect(mm("0.855", "mm")).toBe("ambiguous");
    expect(mm("0.855", "cm")).toBe("ambiguous");
    expect(mm("1.8551855", "mm")).toBe("ambiguous");
    expect(mm("0,85", "cm")).toEqual([9, true]);
    expect(mm("185.5186.2", "cm")).toBe("invalid");
    expect(mm("-5", "cm")).toBe("invalid");
    expect(mm(",", "cm")).toBe("invalid");
    expect(mm("6' 1\"", "cm")).toBe("imperial");
    expect(mm("73 1/2", "cm")).toBe("imperial");
    expect(mm("", "cm")).toBe("empty");
    expect(mm("100", "m")).toEqual([MEASUREMENT_LIMITS.maxValueMm, false]);
    expect(mm("100,0005", "m")).toBe("tooLarge");
    expect(mm("185185", "cm")).toBe("tooLarge");
    expect(mm("9".repeat(24), "mm")).toBe("tooLarge");
    expect(mm("9".repeat(25), "mm")).toBe("invalid");
  });

  it("shows a stored value in its unit, and that text reads back as the same value", () => {
    expect(formatValue(1855, "cm")).toBe("185,5");
    expect(formatValue(1855, "m")).toBe("1,855");
    expect(formatValue(2000, "m")).toBe("2");
    expect(formatValue(5, "m")).toBe("0,005");
    expect(formatValue(1855, "mm")).toBe("1855");
    for (const unit of measurementUnits)
      for (let value = 0; value <= MEASUREMENT_LIMITS.maxValueMm; value += 7)
        if (mm(formatValue(value, unit), unit)[0] !== value) expect.fail(`${value} mm in ${unit}`);
  });
});
