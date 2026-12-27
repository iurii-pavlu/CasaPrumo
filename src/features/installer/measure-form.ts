/**
 * The measurement form of the phone (C-08, docs/03_screens.md S-26): which fields it goes through,
 * in which unit each one starts and where it opens again. Pure; `measure-sheet.tsx` draws it and
 * `parseTyped` (src/lib/measurements.ts) reads what is typed.
 */
import type {
  MeasurementField,
  MeasurementJobType,
  MeasurementSet,
  MeasurementTemplates,
  MeasurementUnit,
} from "@/lib/measurements";

/** A set as the phone shows it. */
export interface PhoneMeasurementSet extends MeasurementSet {
  /** Taken by this person on this visit: only such a set can be continued, until Finish. */
  mine: boolean;
}

/** What the phone app reads with the day. */
export interface PhoneMeasurements {
  /** The templates in force (Settings → «Шаблоны замеров»). */
  templates: MeasurementTemplates;
  /** Sets of the order of each job on Today, oldest first; a job without sets may be missing. */
  byJob: Record<string, PhoneMeasurementSet[]>;
}

/** One value as the form sends it: the text exactly as typed; the server makes the millimetres. */
export interface TypedValue {
  setId: string;
  jobType: MeasurementJobType;
  place: string;
  field: string;
  typed: string;
  unit: MeasurementUnit;
  note: string;
}

/** A new set's id, chosen on the phone (a v4 UUID; `randomUUID` is missing on plain http). */
export function newSetId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

/**
 * The fields the form asks for, in order: the template's, then those the set holds although the
 * owner has taken them off the template since. A measured field keeps the names it was measured under.
 */
export function stepsOf(
  template: readonly MeasurementField[],
  set: Pick<MeasurementSet, "values"> | undefined,
): MeasurementField[] {
  const measured = new Map(
    set?.values.map((v) => [v.field, { key: v.field, labelRu: v.labelRu, labelPt: v.labelPt, unit: v.unit }]),
  );
  const known = new Set(template.map((f) => f.key));
  return [
    ...template.map((f) => measured.get(f.key) ?? f),
    ...[...measured.values()].filter((f) => !known.has(f.key)),
  ];
}

/** Where a set opens again: its first field without a value, or the first one when all have one. */
export function resumeStep(
  steps: readonly MeasurementField[],
  set: Pick<MeasurementSet, "values"> | undefined,
): number {
  const missing = steps.findIndex((f) => !set?.values.some((v) => v.field === f.key));
  return missing === -1 ? 0 : missing;
}

/** The unit chosen in this form instead of the template's, by the template's unit. */
export type UnitChoice = Partial<Record<MeasurementUnit, MeasurementUnit>>;

/**
 * The unit a field starts in. A tape set to mm types mm into every field, so a person who switched
 * one «cm» field to mm gets mm on the next «cm» fields too; fields the owner set to another unit
 * (a VESA size in mm) keep it.
 */
export const startUnit = (field: MeasurementField, chosen: UnitChoice): MeasurementUnit =>
  chosen[field.unit] ?? field.unit;

const CURTAINS = /cortin|persian|trilho|var(ao|oes)|blackout|штор|карниз|жалюзи|гардин|тюл/;
const TV = /\btvs?\b|televis|телевиз|(^|[^а-яё])тв([^а-яё]|$)/;
const FURNITURE =
  /move(l|is)|armario|guarda-?roupa|estante|comoda|cama|mesa|montagem|мебел|шкаф|сборк|комод|кроват|стеллаж|стол/;

/**
 * The job type the order's title speaks of, to start with; the person can change it. An order has
 * no type of its own, only the title the office typed in Russian or Portuguese. Curtains and TV go
 * before furniture («montagem de suporte de TV»); of those two, the one named first.
 */
export function suggestJobType(title: string): MeasurementJobType | null {
  const text = title
    .toLowerCase()
    .replace(/ё/g, "е")
    .normalize("NFD")
    .replace(/[\u0300-\u0304\u0327]/g, "");
  const curtains = text.search(CURTAINS);
  const tv = text.search(TV);
  if (curtains !== -1 && (tv === -1 || curtains < tv)) return "curtains_blinds";
  if (tv !== -1) return "tv_mount";
  return FURNITURE.test(text) ? "furniture_assembly" : null;
}

/** The list with `set` in place of its earlier state, or added at the end. */
export function withSet(
  sets: readonly PhoneMeasurementSet[],
  set: PhoneMeasurementSet,
): PhoneMeasurementSet[] {
  return sets.some((s) => s.id === set.id) ? sets.map((s) => (s.id === set.id ? set : s)) : [...sets, set];
}

/** The demo's save, on the device only: what the server would answer for this value. */
export function saveOnDevice(
  sets: readonly PhoneMeasurementSet[],
  field: MeasurementField,
  value: TypedValue & { valueMm: number },
  jobId: string,
  now: string,
): PhoneMeasurementSet {
  const old = sets.find((s) => s.id === value.setId);
  const saved = {
    field: field.key,
    labelRu: field.labelRu,
    labelPt: field.labelPt,
    valueMm: value.valueMm,
    unit: value.unit,
    note: value.note.trim() || null,
    photoFileId: null,
  };
  const values = old?.values ?? [];
  return {
    id: value.setId,
    orderId: jobId,
    jobId,
    jobType: value.jobType,
    place: value.place.trim() || null,
    takenBy: { id: "demo", name: "" },
    takenAt: old?.takenAt ?? now,
    mine: true,
    values: values.some((v) => v.field === field.key)
      ? values.map((v) => (v.field === field.key ? saved : v))
      : [...values, saved],
  };
}
