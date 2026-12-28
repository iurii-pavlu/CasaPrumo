/**
 * Measurements of a job (C-06, docs/BACKEND.md §4.4; roadmap epic C7): the job types, the units,
 * the templates (which fields are measured for each type) and the one rule that turns a typed value
 * into millimetres (C-08). Pure and shared by the server, the Settings card and the phone's form.
 *
 * A value is stored in whole millimetres whatever unit it was typed in; `unit` only says how the
 * field is typed and shown. The owner edits the templates in Settings → «Компания»; a stored
 * measurement keeps the names its field had that day, so a later edit never changes the record.
 */

export const measurementJobTypes = ["curtains_blinds", "tv_mount", "furniture_assembly"] as const;
export type MeasurementJobType = (typeof measurementJobTypes)[number];

export const measurementUnits = ["mm", "cm", "m"] as const;
export type MeasurementUnit = (typeof measurementUnits)[number];

export const MEASUREMENT_LIMITS = {
  /** Fields of one job type. */
  maxFields: 30,
  /** Name of a field, in each language. */
  maxLabel: 60,
  maxKey: 40,
  /** 100 m: longer than any wall or rail we install on. */
  maxValueMm: 100_000,
  /** Room or window the set was taken at, e.g. «Sala, janela 1». */
  maxPlace: 80,
  maxNote: 500,
} as const;

/** Code of a field: Latin letters and digits with hyphens, e.g. `largura-do-vao`. */
export const FIELD_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface MeasurementField {
  /** Stable code within its job type; it stays when the owner renames the field. */
  key: string;
  labelRu: string;
  labelPt: string;
  /** The unit the field is typed and shown in; the owner's choice per field. */
  unit: MeasurementUnit;
}

/** The fields of each job type, in the order they are measured. */
export type MeasurementTemplates = Record<MeasurementJobType, MeasurementField[]>;

/** The templates in force and their setting's version (0 = the starting list, nothing saved yet). */
export interface StoredMeasurementTemplates {
  templates: MeasurementTemplates;
  version: number;
}

/** One value of a set, with the names its field had when it was measured. */
export interface MeasurementValue {
  field: string;
  labelRu: string;
  labelPt: string;
  valueMm: number;
  unit: MeasurementUnit;
  note: string | null;
  photoFileId: string | null;
}

/** One set as the phone, the order (C-10) and the client's history (C-10) show it. */
export interface MeasurementSet {
  id: string;
  orderId: string;
  jobId: string | null;
  jobType: MeasurementJobType;
  place: string | null;
  takenBy: { id: string; name: string };
  takenAt: string;
  values: MeasurementValue[];
}

const field = (
  key: string,
  labelRu: string,
  labelPt: string,
  unit: MeasurementUnit = "cm",
): MeasurementField => ({ key, labelRu, labelPt, unit });

/** What is measured until the owner saves his own list. */
export const defaultMeasurementTemplates: Readonly<MeasurementTemplates> = {
  curtains_blinds: [
    field("largura-do-vao", "Ширина окна или проёма", "Largura da janela ou do vão"),
    field("altura-do-vao", "Высота окна или проёма", "Altura da janela ou do vão"),
    field("piso-ao-teto", "От пола до потолка", "Do piso ao teto"),
    field("folga-esquerda", "Запас слева от окна", "Folga à esquerda da janela"),
    field("folga-direita", "Запас справа от окна", "Folga à direita da janela"),
    field("largura-do-trilho", "Длина карниза", "Comprimento do trilho ou varão"),
    field("largura-do-cortineiro", "Ширина ниши", "Largura do cortineiro"),
    field("profundidade-do-cortineiro", "Глубина ниши", "Profundidade do cortineiro"),
  ],
  tv_mount: [
    field("largura-da-parede", "Ширина стены", "Largura da parede"),
    field("altura-do-centro", "Высота центра экрана от пола", "Altura do centro da tela até o piso"),
    field("largura-da-tv", "Ширина телевизора", "Largura da TV"),
    field("altura-da-tv", "Высота телевизора", "Altura da TV"),
    field("vesa-horizontal", "VESA по горизонтали", "VESA horizontal", "mm"),
    field("vesa-vertical", "VESA по вертикали", "VESA vertical", "mm"),
    field("tomada-ao-centro", "От розетки до центра экрана", "Da tomada ao centro da tela"),
  ],
  furniture_assembly: [
    field("largura-do-espaco", "Ширина места", "Largura do espaço"),
    field("altura-do-espaco", "Высота места", "Altura do espaço"),
    field("profundidade-do-espaco", "Глубина места", "Profundidade do espaço"),
    field("largura-da-porta", "Ширина двери для заноса", "Largura da porta de passagem"),
    field("altura-do-rodape", "Высота плинтуса", "Altura do rodapé", "mm"),
  ],
};

/** Whether a field is within the limits: the server's check of what the form's parser made. */
export function validField(f: MeasurementField): boolean {
  const label = (text: string) =>
    text === text.trim() && text.length > 0 && text.length <= MEASUREMENT_LIMITS.maxLabel;
  return (
    FIELD_KEY.test(f.key) &&
    f.key.length <= MEASUREMENT_LIMITS.maxKey &&
    label(f.labelRu) &&
    label(f.labelPt) &&
    measurementUnits.includes(f.unit)
  );
}

/**
 * A field's code from its Portuguese name («Largura do vão» → `largura-do-vao`), not one of
 * `taken`: the second field of the same name becomes `largura-do-vao-2`.
 */
export function fieldKeyFrom(labelPt: string, taken: ReadonlySet<string>): string {
  const base =
    labelPt
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MEASUREMENT_LIMITS.maxKey - 4)
      .replace(/-+$/, "") || "campo";
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** Digits after the decimal sign that make whole millimetres in each unit. */
const MM_DIGITS: Record<MeasurementUnit, number> = { mm: 0, cm: 1, m: 3 };

/** Longest text a value may be typed as; a tape types far less. */
export const MAX_TYPED = 24;

const SUFFIX: Record<string, MeasurementUnit> = { mm: "mm", мм: "mm", cm: "cm", см: "cm", m: "m", м: "m" };

export type TypedErrorCode =
  | "empty"
  /** Not a number, e.g. two values run together. */
  | "invalid"
  /** Feet or inches: the tape is not set to metric. */
  | "imperial"
  /** Three or more decimals of a mm or cm: «1.855» is 1855 with a thousands sign, or metres? Never guessed. */
  | "ambiguous"
  | "tooLarge";

export type TypedMeasurement =
  | {
      ok: true;
      valueMm: number;
      /** The unit asked for, or the one typed after the number. */
      unit: MeasurementUnit;
      /** The typed value had parts of a millimetre, so what is stored differs from it. */
      rounded: boolean;
    }
  | { ok: false; error: TypedErrorCode };

/**
 * The rule that makes whole millimetres of a value as it was typed, by hand or by the REEKON
 * tape's keyboard mode: comma or point, half a millimetre rounds away from zero. The phone shows
 * its result before saving and the server applies it to the same text, so both always agree. It
 * works on the digits, never on a float (1.0005 m is 1001 mm). A unit typed after the number wins
 * over `unit`.
 */
export function parseTyped(text: string, unit: MeasurementUnit): TypedMeasurement {
  const typed = text.trim().toLowerCase();
  if (typed === "") return { ok: false, error: "empty" };
  if (typed.length > MAX_TYPED) return { ok: false, error: "invalid" };
  if (/['"′″/]|in$|ft$/.test(typed)) return { ok: false, error: "imperial" };
  const parts = /^(\d*)(?:([.,])(\d*))?\s*(mm|cm|m|мм|см|м)?$/.exec(typed);
  if (!parts || (parts[1] === "" && !parts[3])) return { ok: false, error: "invalid" };
  const [, whole, sign, fraction = "", suffix] = parts;
  const shownIn = suffix ? SUFFIX[suffix] : unit;
  // No tape shows thousandths of a centimetre.
  if (sign && shownIn !== "m" && fraction.length >= 3) return { ok: false, error: "ambiguous" };

  const shift = MM_DIGITS[shownIn];
  const digits = (whole + fraction.slice(0, shift).padEnd(shift, "0")).replace(/^0+(?=\d)/, "");
  if (digits.length > String(MEASUREMENT_LIMITS.maxValueMm).length) return { ok: false, error: "tooLarge" };
  const rest = fraction.slice(shift);
  const valueMm = Number(digits) + (rest !== "" && rest[0] >= "5" ? 1 : 0);
  if (valueMm > MEASUREMENT_LIMITS.maxValueMm) return { ok: false, error: "tooLarge" };
  return { ok: true, valueMm, unit: shownIn, rounded: /[1-9]/.test(rest) };
}

/**
 * A stored value in the unit it was typed in, exact to the millimetre: 1855 mm is «185,5» cm or
 * «1,855» m. Both languages write a comma. What it returns, `parseTyped` reads back as the same value.
 */
export function formatValue(valueMm: number, unit: MeasurementUnit): string {
  const shift = MM_DIGITS[unit];
  if (shift === 0) return String(valueMm);
  const digits = String(valueMm).padStart(shift + 1, "0");
  const fraction = digits.slice(-shift).replace(/0+$/, "");
  return digits.slice(0, -shift) + (fraction && `,${fraction}`);
}
