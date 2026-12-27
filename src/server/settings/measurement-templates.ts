/**
 * Measurement templates (C-06, docs/BACKEND.md §4.4): the setting `measurements.templates` holds
 * the fields of each job type (`src/lib/measurements.ts`), in the order they are measured. Until
 * the owner saves his own list, the starting one applies.
 *
 * Versioned like every setting: a save adds the next `version` in force from now, and a stored
 * measurement keeps the names of its fields, so an edit changes only what is measured next. Only
 * an active owner saves; a save made from an older version of the list is refused (`STALE`)
 * instead of overwriting the newer one; each save writes one journal entry with what changed.
 */
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { settings, users } from "@/db/schema";
import {
  defaultMeasurementTemplates,
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  measurementUnits,
  validField,
  type MeasurementField,
  type MeasurementJobType,
  type MeasurementTemplates,
  type StoredMeasurementTemplates,
} from "@/lib/measurements";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit";

/** `settings.key` of the measurement templates. */
export const MEASUREMENT_TEMPLATES_KEY = "measurements.templates";

const fieldValue = z
  .object({
    key: z.string(),
    labelRu: z.string(),
    labelPt: z.string(),
    unit: z.enum(measurementUnits),
  })
  .strict()
  .refine(validField, "a field is outside its limits");

const fieldsValue = z
  .array(fieldValue)
  .min(1)
  .max(MEASUREMENT_LIMITS.maxFields)
  .refine((list) => new Set(list.map((f) => f.key)).size === list.length, "field codes repeat");

/** A stored row holds every job type, so a partial row never drops a form quietly. */
export const measurementTemplatesValue = z
  .object({ curtains_blinds: fieldsValue, tv_mount: fieldsValue, furniture_assembly: fieldsValue })
  .strict();

export type MeasurementTemplatesErrorCode =
  "FORBIDDEN" | "INVALID" | "UNCHANGED" | "STALE" | "SETTINGS_INVALID";

export class MeasurementTemplatesError extends Error {
  readonly code: MeasurementTemplatesErrorCode;

  constructor(code: MeasurementTemplatesErrorCode, message: string) {
    super(message);
    this.name = "MeasurementTemplatesError";
    this.code = code;
  }
}

/**
 * The templates in force at `at` and their version (0 = the starting list, nothing saved yet).
 * A row that does not parse is an error, never a quiet return to the starting list.
 */
export async function loadMeasurementTemplates(
  db: DbExecutor,
  at: Date,
): Promise<StoredMeasurementTemplates> {
  const [row] = await db
    .select({ value: settings.value, version: settings.version })
    .from(settings)
    .where(and(eq(settings.key, MEASUREMENT_TEMPLATES_KEY), lte(settings.effectiveFrom, at)))
    .orderBy(desc(settings.effectiveFrom), desc(settings.version))
    .limit(1);
  if (!row) return { templates: defaultMeasurementTemplates, version: 0 };
  const parsed = measurementTemplatesValue.safeParse(row.value);
  if (!parsed.success)
    throw new MeasurementTemplatesError(
      "SETTINGS_INVALID",
      `Setting "${MEASUREMENT_TEMPLATES_KEY}" is not valid`,
    );
  return { templates: parsed.data, version: row.version };
}

/** The job types in the journal's Russian. */
export const jobTypeRu: Record<MeasurementJobType, string> = {
  curtains_blinds: "шторы и жалюзи",
  tv_mount: "крепление ТВ",
  furniture_assembly: "сборка мебели",
};
const unitRu = { mm: "мм", cm: "см", m: "м" } as const;

/** Each change in the journal's Russian, per job type. */
export function templateChangesRu(before: MeasurementTemplates, after: MeasurementTemplates): string[] {
  const out: string[] = [];
  for (const type of measurementJobTypes) {
    const parts: string[] = [];
    const was = new Map(before[type].map((f) => [f.key, f]));
    const now = new Map(after[type].map((f) => [f.key, f]));
    for (const f of after[type]) {
      const old = was.get(f.key);
      if (!old) {
        parts.push(`добавлено «${f.labelRu}» (${unitRu[f.unit]})`);
        continue;
      }
      if (old.labelRu !== f.labelRu) parts.push(`«${old.labelRu}» → «${f.labelRu}»`);
      if (old.labelPt !== f.labelPt)
        parts.push(`«${f.labelRu}» по-португальски: ${old.labelPt} → ${f.labelPt}`);
      if (old.unit !== f.unit) parts.push(`«${f.labelRu}»: ${unitRu[old.unit]} → ${unitRu[f.unit]}`);
    }
    for (const f of before[type]) if (!now.has(f.key)) parts.push(`убрано «${f.labelRu}»`);
    // The order of the fields both lists have.
    const kept = (list: MeasurementField[], other: Map<string, MeasurementField>) =>
      list.filter((f) => other.has(f.key)).map((f) => f.key);
    if (kept(before[type], now).join() !== kept(after[type], was).join()) parts.push("изменён порядок полей");
    if (parts.length > 0) out.push(`${jobTypeRu[type]}: ${parts.join(", ")}`);
  }
  return out;
}

/**
 * Saves `next` as the templates in force from `at`, inside the caller's `withAudit` transaction.
 * `expectedVersion` is the version the form was opened with. Refuses (nothing written):
 * `FORBIDDEN` for anyone but the active owner, `INVALID` for a list outside the limits, `STALE`
 * when a newer version was saved meanwhile, `UNCHANGED` when nothing differs.
 */
export async function saveMeasurementTemplates(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: MeasurementTemplates,
  expectedVersion: number,
  at: Date = new Date(),
): Promise<MeasurementTemplates> {
  if (!z.guid().safeParse(actorId).success)
    throw new MeasurementTemplatesError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new MeasurementTemplatesError("FORBIDDEN", "Only the active owner edits the templates");
  // The database checks again that this transaction is the active owner's (migration 0034).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));

  const parsed = measurementTemplatesValue.safeParse(next);
  if (!parsed.success) throw new MeasurementTemplatesError("INVALID", "A template is outside its limits");
  const value = parsed.data;

  // Two saves at once would take the same next version; one waits for the other, then is stale.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:measurements'))`);
  const before = await loadMeasurementTemplates(tx, at);
  if (before.version !== expectedVersion)
    throw new MeasurementTemplatesError("STALE", "The templates changed since the form was opened");
  const changes = templateChangesRu(before.templates, value);
  if (changes.length === 0) throw new MeasurementTemplatesError("UNCHANGED", "Nothing changed");

  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, MEASUREMENT_TEMPLATES_KEY));
  await tx.insert(settings).values({
    key: MEASUREMENT_TEMPLATES_KEY,
    value,
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  audit.record({
    section: "settings",
    action: before.version === 0 ? "create" : "update",
    entityType: "setting",
    entityId: MEASUREMENT_TEMPLATES_KEY,
    summaryRu: `Шаблоны замеров: ${changes.join("; ")}`,
    diff: { before: before.templates, after: value },
  });
  return value;
}
