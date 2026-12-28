import { describe, expect, it } from "vitest";
import { defaultMeasurementTemplates, type MeasurementValue } from "@/lib/measurements";
import {
  newSetId,
  resumeStep,
  saveOnDevice,
  startUnit,
  stepsOf,
  suggestJobType,
  withSet,
  type TypedValue,
} from "./measure-form";

const template = defaultMeasurementTemplates.tv_mount.slice(0, 3);
const measured = (field: string, over: Partial<MeasurementValue> = {}): MeasurementValue => ({
  field,
  labelRu: `${field} ru`,
  labelPt: `${field} pt`,
  valueMm: 100,
  unit: "mm",
  note: null,
  photoFileId: null,
  ...over,
});

describe("the phone's measurement form (C-08)", () => {
  it("asks the template's fields, then those the owner has taken off it since", () => {
    expect(stepsOf(template, undefined)).toEqual(template);
    const set = { values: [measured("antiga"), measured(template[1].key)] };
    const steps = stepsOf(template, set);
    expect(steps.map((f) => f.key)).toEqual([...template.map((f) => f.key), "antiga"]);
    // A measured field keeps the names of its day.
    expect(steps[1].labelRu).toBe(`${template[1].key} ru`);
    expect(steps[0]).toEqual(template[0]);
  });

  it("opens a set again at its first field without a value", () => {
    const steps = stepsOf(template, undefined);
    expect(resumeStep(steps, undefined)).toBe(0);
    expect(resumeStep(steps, { values: [measured(template[0].key), measured(template[2].key)] })).toBe(1);
    expect(resumeStep(steps, { values: template.map((f) => measured(f.key)) })).toBe(0);
  });

  it("keeps a unit chosen for the tape on the fields of the same template unit only", () => {
    const [cm] = template;
    const vesa = defaultMeasurementTemplates.tv_mount.find((f) => f.unit === "mm")!;
    expect(startUnit(cm, {})).toBe("cm");
    expect(startUnit(cm, { cm: "mm" })).toBe("mm");
    expect(startUnit(vesa, { cm: "m" })).toBe("mm");
  });

  it("starts with the job type the order's title speaks of", () => {
    for (const [title, type] of [
      ["Cortina na sala", "curtains_blinds"],
      ["3 карниза + ТВ", "curtains_blinds"],
      ['TV 55" e 2 trilhos', "tv_mount"],
      ["Montagem de suporte de TV", "tv_mount"],
      ["Подвесить ТВ", "tv_mount"],
      ["Montagem de guarda-roupa", "furniture_assembly"],
      ["Móveis do quarto", "furniture_assembly"],
      ["Lavar a fachada", null],
      ["Стойка", null],
    ] as const)
      expect(suggestJobType(title), title).toBe(type);
  });

  it("makes a set id that the server takes", () => {
    const ids = [newSetId(), newSetId()];
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("keeps the demo's values on the device, one per field", () => {
    const value: TypedValue & { valueMm: number } = {
      setId: "s1",
      jobType: "tv_mount",
      place: " Sala ",
      field: template[0].key,
      typed: "185,5",
      unit: "cm",
      note: "",
      valueMm: 1855,
    };
    const first = saveOnDevice([], template[0], value, "job-1", "2026-12-07T12:00:00.000Z");
    expect(first).toMatchObject({ id: "s1", place: "Sala", mine: true });
    const again = saveOnDevice(
      [first],
      template[0],
      { ...value, valueMm: 1860, note: "gesso" },
      "job-1",
      "x",
    );
    expect(again.values.map((v) => [v.valueMm, v.note])).toEqual([[1860, "gesso"]]);
    expect(again.takenAt).toBe(first.takenAt);
    expect(withSet([first], again)).toEqual([again]);
    expect(withSet([first], { ...again, id: "s2" })).toHaveLength(2);
  });
});
