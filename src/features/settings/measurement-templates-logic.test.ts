import { describe, expect, it } from "vitest";
import { defaultMeasurementTemplates } from "@/lib/measurements";
import {
  moveField,
  nextFieldId,
  parseTemplatesDraft,
  templatesDraftFrom,
  typesWithErrors,
  type FieldDraft,
} from "./measurement-templates-logic";

const added = (labelRu: string, labelPt: string): FieldDraft => ({
  id: "new-1",
  key: "",
  labelRu,
  labelPt,
  unit: "cm",
});

describe("measurement templates form (C-06)", () => {
  it("round-trips the setting through the draft", () => {
    expect(parseTemplatesDraft(templatesDraftFrom(defaultMeasurementTemplates))).toEqual({
      templates: defaultMeasurementTemplates,
    });
  });

  it("gives a new field a code no field of its type has, and keeps the code of a renamed one", () => {
    const draft = templatesDraftFrom(defaultMeasurementTemplates);
    draft.tv_mount[0] = { ...draft.tv_mount[0], labelPt: "Parede inteira", labelRu: " Вся стена " };
    draft.tv_mount.push(added("Ширина стены", "Largura da parede"));
    const parsed = parseTemplatesDraft(draft);
    if (!("templates" in parsed)) throw new Error("expected templates");
    expect(parsed.templates.tv_mount[0]).toEqual({
      key: "largura-da-parede",
      labelRu: "Вся стена",
      labelPt: "Parede inteira",
      unit: "cm",
    });
    expect(parsed.templates.tv_mount.at(-1)!.key).toBe("largura-da-parede-2");
  });

  it("names every wrong field and the job types to look at", () => {
    const draft = templatesDraftFrom(defaultMeasurementTemplates);
    draft.curtains_blinds = [];
    draft.furniture_assembly = [
      added("Ширина", "Largura"),
      { ...added("ширина", ""), id: "new-2" },
      { ...added("я".repeat(61), "Altura"), id: "new-3" },
    ];
    const parsed = parseTemplatesDraft(draft);
    expect(parsed).toEqual({
      errors: {
        curtains_blinds: "empty",
        "furniture_assembly.1.labelRu": "repeated",
        "furniture_assembly.1.labelPt": "required",
        "furniture_assembly.2.labelRu": "tooLong",
      },
    });
    if ("errors" in parsed)
      expect(typesWithErrors(parsed.errors)).toEqual(["curtains_blinds", "furniture_assembly"]);
  });

  it("refuses more than 30 fields", () => {
    const draft = templatesDraftFrom(defaultMeasurementTemplates);
    draft.tv_mount = Array.from({ length: 31 }, (_, i) => ({
      ...added(`Поле ${i}`, `Campo ${i}`),
      id: `${i}`,
    }));
    expect(parseTemplatesDraft(draft)).toEqual({ errors: { tv_mount: "tooMany" } });
  });

  it("moves a field one place and stops at the ends", () => {
    const fields = templatesDraftFrom(defaultMeasurementTemplates).furniture_assembly;
    const ids = (list: FieldDraft[]) => list.map((f) => f.id);
    const [a, b, ...rest] = ids(fields);
    expect(ids(moveField(fields, 1, -1))).toEqual([b, a, ...rest]);
    expect(ids(moveField(fields, 0, -1))).toEqual(ids(fields));
    expect(ids(moveField(fields, fields.length - 1, 1))).toEqual(ids(fields));
  });

  it("gives an added field an id no other field has", () => {
    expect(nextFieldId([])).toBe("new-1");
    expect(nextFieldId([{ ...added("a", "a"), id: "new-2" }])).toBe("new-3");
  });
});
