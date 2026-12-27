/**
 * Measurements of a job (C-06, docs/BACKEND.md §4.4; roadmap epic C7): the job types, the units
 * and the templates (which fields are measured for each type). Pure and shared by the server, the
 * Settings card and, from C-08, the phone's form.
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
