/**
 * Settings → Компания → «Шаблоны замеров» (C-06): the form's draft of `measurements.templates`
 * (src/lib/measurements.ts) and its parsing. Shared by the card, its action and the tests; the
 * server checks the same limits again (src/server/settings/measurement-templates.ts).
 */
import {
  fieldKeyFrom,
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  type MeasurementJobType,
  type MeasurementTemplates,
  type MeasurementUnit,
} from "@/lib/measurements";

export interface FieldDraft {
  /** React's key and the form's error key; stays while the field moves. */
  id: string;
  /** The stored code; empty for a field added now, which gets its code from its Portuguese name. */
  key: string;
  labelRu: string;
  labelPt: string;
  unit: MeasurementUnit;
}

export type TemplatesDraft = Record<MeasurementJobType, FieldDraft[]>;

export type TemplateError = "required" | "tooLong" | "repeated" | "empty" | "tooMany";
/** `<type>` for the whole list, `<type>.<i>.labelRu|labelPt` for a field. */
export type TemplateErrors = Record<string, TemplateError>;

export function templatesDraftFrom(templates: MeasurementTemplates): TemplatesDraft {
  return Object.fromEntries(
    measurementJobTypes.map((type) => [type, templates[type].map((f) => ({ id: f.key, ...f }))]),
  ) as TemplatesDraft;
}

/** A new empty field's id, unique in its list. */
export function nextFieldId(fields: readonly FieldDraft[]): string {
  let n = fields.length + 1;
  while (fields.some((f) => f.id === `new-${n}`)) n += 1;
  return `new-${n}`;
}

/** The list with the field at `index` moved one place up (-1) or down (+1); unchanged at the ends. */
export function moveField(fields: readonly FieldDraft[], index: number, by: -1 | 1): FieldDraft[] {
  const to = index + by;
  const next = [...fields];
  if (index < 0 || index >= next.length || to < 0 || to >= next.length) return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** Job types that have an error, in the form's order. */
export function typesWithErrors(errors: TemplateErrors): MeasurementJobType[] {
  return measurementJobTypes.filter((type) =>
    Object.keys(errors).some((key) => key === type || key.startsWith(`${type}.`)),
  );
}

/** The draft as `measurements.templates`, or the errors of its fields. */
export function parseTemplatesDraft(
  draft: TemplatesDraft,
): { templates: MeasurementTemplates } | { errors: TemplateErrors } {
  const errors: TemplateErrors = {};
  const templates = {} as MeasurementTemplates;
  for (const type of measurementJobTypes) {
    const fields = draft[type];
    if (fields.length === 0) errors[type] = "empty";
    if (fields.length > MEASUREMENT_LIMITS.maxFields) errors[type] = "tooMany";
    const taken = new Set(fields.map((f) => f.key).filter((key) => key !== ""));
    const names = { labelRu: new Set<string>(), labelPt: new Set<string>() };
    templates[type] = fields.map((f, i) => {
      const text = { labelRu: f.labelRu.trim(), labelPt: f.labelPt.trim() };
      for (const name of ["labelRu", "labelPt"] as const) {
        const same = text[name].toLowerCase();
        if (same === "") errors[`${type}.${i}.${name}`] = "required";
        else if (text[name].length > MEASUREMENT_LIMITS.maxLabel) errors[`${type}.${i}.${name}`] = "tooLong";
        else if (names[name].has(same)) errors[`${type}.${i}.${name}`] = "repeated";
        names[name].add(same);
      }
      const key = f.key === "" ? fieldKeyFrom(text.labelPt, taken) : f.key;
      taken.add(key);
      return { key, ...text, unit: f.unit };
    });
  }
  return Object.keys(errors).length > 0 ? { errors } : { templates };
}
