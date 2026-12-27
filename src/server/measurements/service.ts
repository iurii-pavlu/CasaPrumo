/**
 * Measurements taken on a job (C-06, docs/BACKEND.md §4.4; roadmap epic C7). ADR 0011: an
 * installer writes no table directly, so these services check the person and the job exactly as
 * Start and Finish do (`lockOwnJob`: an active installer or the owner, their own job, the job and
 * its order locked), take the time from the server's clock, then write as `system` with the
 * journal entry in the same transaction (invariant 7).
 *
 * Values are saved between Start («У клиента») and Finish. The phone may save one field at a time
 * or the whole form: a save adds the fields it names or changes them, and a repeated save writes
 * nothing. After Finish the record is closed; a correction by the owner or the manager, with a
 * reason, is C-10. The phone's form is `src/features/installer/measure-sheet.tsx` (C-08).
 *
 * The journal keeps the values (what was measured, before and after), never the place or a note's
 * words: they are free text about a client's home and must not outlive an LGPD erasure.
 */
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { Role } from "@/demo/types";
import {
  FIELD_KEY,
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  measurementUnits,
  type MeasurementSet,
} from "@/lib/measurements";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext, DbExecutor } from "@/server/audit/types";
import type { FileStorage } from "@/server/files";
import type { PreparedImage } from "@/server/files/images";
import { assertWorkable, lockOwnJob, UUID, type Locked } from "@/server/installer/service";
import { orderNumber } from "@/server/repositories/db/shared";
import { jobTypeRu, loadMeasurementTemplates } from "@/server/settings/measurement-templates";
import { MeasurementError } from "./errors";

/** Most sets on one job, and photos ever taken for one value: a stuck button must not write forever. */
export const MAX_SETS = 50;
export const MAX_VALUE_PHOTOS = 10;

/** `files.entity_type` of a measurement's photo; `entity_id` is the measurement. */
export const MEASUREMENT_FILE = "measurement";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s))
    .nullable();

/** What the phone sends: the set it is filling (its own new id, or one it saved before) and values. */
export const measurementInput = z
  .object({
    setId: z.guid(),
    jobType: z.enum(measurementJobTypes),
    place: optionalText(MEASUREMENT_LIMITS.maxPlace),
    values: z
      .array(
        z
          .object({
            field: z.string().max(MEASUREMENT_LIMITS.maxKey).regex(FIELD_KEY),
            valueMm: z.int().min(0).max(MEASUREMENT_LIMITS.maxValueMm),
            unit: z.enum(measurementUnits),
            note: optionalText(MEASUREMENT_LIMITS.maxNote),
          })
          .strict(),
      )
      .min(1)
      .max(MEASUREMENT_LIMITS.maxFields)
      .refine((v) => new Set(v.map((x) => x.field)).size === v.length, "a field repeats"),
  })
  .strict();

export type MeasurementInput = z.input<typeof measurementInput>;

type SetRow = typeof schema.measurementSets.$inferSelect;

/** The sets matching `where`, oldest first, read with the rows the current scope may see. */
async function readSets(
  tx: DbExecutor,
  where: { orderIds: string[] } | { setId: string },
): Promise<MeasurementSet[]> {
  const sets = await tx
    .select({ set: schema.measurementSets, name: schema.users.name })
    .from(schema.measurementSets)
    .innerJoin(schema.users, eq(schema.users.id, schema.measurementSets.takenBy))
    .where(
      and(
        "orderIds" in where
          ? inArray(schema.measurementSets.orderId, where.orderIds)
          : eq(schema.measurementSets.id, where.setId),
        isNull(schema.measurementSets.deletedAt),
      ),
    )
    .orderBy(asc(schema.measurementSets.takenAt), asc(schema.measurementSets.id));
  if (sets.length === 0) return [];
  const rows = await tx
    .select()
    .from(schema.measurements)
    .where(
      inArray(
        schema.measurements.setId,
        sets.map((s) => s.set.id),
      ),
    )
    .orderBy(asc(schema.measurements.position), asc(schema.measurements.id));
  return sets.map(({ set, name }) => ({
    id: set.id,
    orderId: set.orderId,
    jobId: set.jobId,
    jobType: set.jobType,
    place: set.place,
    takenBy: { id: set.takenBy, name },
    takenAt: set.takenAt.toISOString(),
    values: rows
      .filter((r) => r.setId === set.id)
      .map((r) => ({
        field: r.field,
        labelRu: r.labelRu,
        labelPt: r.labelPt,
        valueMm: r.valueMm,
        unit: r.unit,
        note: r.note,
        photoFileId: r.photoFileId,
      })),
  }));
}

/** Sets of one order for a signed-in person: the row rules decide (an installer only on own orders). */
export async function readOrderMeasurements(
  db: DbExecutor,
  reader: { role: Role; personId: string },
  orderId: string,
): Promise<MeasurementSet[]> {
  if (!UUID.test(orderId)) return [];
  return withRowScope(db, rowScopeOf(reader), async (tx) => {
    // Said here too (invariant 6): an installer reads only the orders they are on.
    if (reader.role === "installer") {
      const [own] = await tx
        .select({ orderId: schema.orderInstallers.orderId })
        .from(schema.orderInstallers)
        .where(
          and(
            eq(schema.orderInstallers.orderId, orderId),
            eq(schema.orderInstallers.userId, reader.personId),
          ),
        );
      if (!own) return [];
    }
    return readSets(tx, { orderIds: [orderId] });
  });
}

/**
 * The sets of the orders on a person's phone (C-08), by order, read in the row scope `tx` already
 * has. Only orders the person is on, said here too (invariant 6): someone taken off an order no
 * longer gets its measurements, even while the visit still names them.
 */
export async function phoneMeasurementsOf(
  tx: DbExecutor,
  personId: string,
  orderIds: readonly string[],
): Promise<Map<string, MeasurementSet[]>> {
  if (orderIds.length === 0) return new Map();
  const own = await tx
    .select({ orderId: schema.orderInstallers.orderId })
    .from(schema.orderInstallers)
    .where(
      and(
        inArray(schema.orderInstallers.orderId, [...orderIds]),
        eq(schema.orderInstallers.userId, personId),
      ),
    );
  if (own.length === 0) return new Map();
  const sets = await readSets(tx, { orderIds: own.map((o) => o.orderId) });
  return Map.groupBy(sets, (s) => s.orderId);
}

/** The job is being worked on: started, not finished, its order open. */
function assertMeasuring({ job, order }: Locked): void {
  if (job.finishedAt) throw new MeasurementError("ALREADY_FINISHED", "The job is finished");
  assertWorkable(order);
  if (!job.startedAt) throw new MeasurementError("NOT_STARTED", "Measure after arriving at the client's");
}

/** The person's own set on this job, or SET_NOT_FOUND. */
async function ownSet(tx: DbExecutor, setId: string, jobId: string, actorId: string): Promise<SetRow | null> {
  const [set] = await tx.select().from(schema.measurementSets).where(eq(schema.measurementSets.id, setId));
  if (!set) return null;
  if (set.jobId !== jobId || set.takenBy !== actorId || set.deletedAt)
    throw new MeasurementError("SET_NOT_FOUND", "No such measurements on this job");
  return set;
}

/** A save that changes nothing: its transaction is rolled back and the set returned as it is. */
class NothingChanged extends Error {
  readonly set: MeasurementSet;
  constructor(set: MeasurementSet) {
    super("nothing changed");
    this.name = "NothingChanged";
    this.set = set;
  }
}

/**
 * Saves values of one set on the person's job: a new set under the id the phone chose, or more or
 * changed values of the set it saved before. A field is known when the job type's template has it
 * now or the set holds it already (the owner may edit the template while someone measures). Throws
 * MeasurementError, or JobFlowError of `lockOwnJob` (FORBIDDEN, JOB_NOT_FOUND, ORDER_CLOSED,
 * ORDER_NOT_READY). Call it as the top-level transaction, as `runJobCommand`: it acts as `system`
 * until the end of the transaction.
 */
export async function saveMeasurements(
  db: DbExecutor,
  context: AuditContext,
  actor: { personId: string },
  jobId: string,
  input: MeasurementInput,
  now: Date = new Date(),
): Promise<MeasurementSet> {
  const parsed = measurementInput.safeParse(input);
  if (!parsed.success)
    throw new MeasurementError("INVALID_INPUT", "The measurements are not valid", {
      fields: parsed.error.issues.map((i) => i.path.join(".")),
    });
  const { jobType, place, values } = parsed.data;
  const setId = parsed.data.setId.toLowerCase();
  try {
    return await withAudit(db, context, async (tx, audit) => {
      const locked = await lockOwnJob(tx, actor.personId, jobId);
      assertMeasuring(locked);
      const { actorName, job, order } = locked;
      const set = await ownSet(tx, setId, job.id, actor.personId);
      if (set && set.jobType !== jobType)
        throw new MeasurementError("INVALID_INPUT", "The set is of another job type", {
          fields: ["jobType"],
        });
      if (!set) {
        const [{ n }] = await tx
          .select({ n: count() })
          .from(schema.measurementSets)
          .where(eq(schema.measurementSets.jobId, job.id));
        if (n >= MAX_SETS)
          throw new MeasurementError("TOO_MANY_SETS", "Too many measurements on one job", { max: MAX_SETS });
      }

      const { templates } = await loadMeasurementTemplates(tx, now);
      const rows = set
        ? await tx.select().from(schema.measurements).where(eq(schema.measurements.setId, set.id))
        : [];
      const stored = new Map(rows.map((r) => [r.field, r] as const));
      const unknown = values.filter(
        (v) => !stored.has(v.field) && !templates[jobType].some((f) => f.key === v.field),
      );
      if (unknown.length > 0)
        throw new MeasurementError("UNKNOWN_FIELD", "The template has no such field", {
          fields: unknown.map((v) => v.field),
        });

      if (!set)
        await tx.insert(schema.measurementSets).values({
          id: setId,
          orderId: order.id,
          jobId: job.id,
          jobType,
          place,
          takenBy: actor.personId,
          takenAt: now,
        });
      const placeChanged = set !== null && set.place !== place;
      if (placeChanged)
        await tx
          .update(schema.measurementSets)
          .set({ place, updatedAt: now })
          .where(eq(schema.measurementSets.id, setId));

      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const notes: string[] = [];
      for (const v of values) {
        const old = stored.get(v.field);
        if (old && old.valueMm === v.valueMm && old.unit === v.unit && old.note === v.note) continue;
        if (old) {
          await tx
            .update(schema.measurements)
            .set({ valueMm: v.valueMm, unit: v.unit, note: v.note, updatedAt: now })
            .where(eq(schema.measurements.id, old.id));
          before[v.field] = { mm: old.valueMm, unit: old.unit };
        } else {
          const position = templates[jobType].findIndex((f) => f.key === v.field);
          const { labelRu, labelPt } = templates[jobType][position];
          await tx.insert(schema.measurements).values({
            setId,
            position,
            field: v.field,
            labelRu,
            labelPt,
            valueMm: v.valueMm,
            unit: v.unit,
            note: v.note,
          });
        }
        after[v.field] = { mm: v.valueMm, unit: v.unit };
        if ((old?.note ?? null) !== v.note) notes.push(v.field);
      }
      const [saved] = await readSets(tx, { setId });
      const changed = Object.keys(after).length;
      if (set && changed === 0 && !placeChanged) throw new NothingChanged(saved);

      const label = orderNumber(order.number);
      audit.record({
        section: "jobs",
        action: set ? "update" : "create",
        entityType: "measurement_set",
        entityId: setId,
        summaryRu: `${actorName} ${set ? "изменил(а)" : "снял(а)"} замеры по заказу ${label}: ${jobTypeRu[jobType]}, полей: ${changed}`,
        diff: {
          before,
          after: {
            ...after,
            ...(!set && { orderNumber: label, jobId: job.id, jobType }),
            ...(placeChanged && { placeChanged: true }),
            ...(notes.length > 0 && { notesChanged: notes }),
          },
        },
      });
      return saved;
    });
  } catch (error) {
    if (error instanceof NothingChanged) return error.set;
    throw error;
  }
}

/**
 * Stores a photo for one saved value of the person's own set; it becomes the photo shown with the
 * value (an earlier one stays in the storage and in `files`, as job photos do). The picture comes
 * already made safe by `prepareImage` (WebP, no EXIF or GPS). Same checks and errors as
 * `saveMeasurements`, and FIELD_NOT_FOUND, TOO_MANY_PHOTOS.
 */
export async function addMeasurementPhoto(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  actor: { personId: string },
  jobId: string,
  target: { setId: string; field: string },
  image: PreparedImage,
  now: Date = new Date(),
): Promise<{ set: MeasurementSet; fileId: string }> {
  if (!UUID.test(target.setId)) throw new MeasurementError("SET_NOT_FOUND", "No such measurements");
  const setId = target.setId.toLowerCase();
  return withAudit(db, context, async (tx, audit) => {
    const locked = await lockOwnJob(tx, actor.personId, jobId);
    assertMeasuring(locked);
    const { actorName, job, order } = locked;
    if (!(await ownSet(tx, setId, job.id, actor.personId)))
      throw new MeasurementError("SET_NOT_FOUND", "No such measurements on this job");
    const [value] = await tx
      .select()
      .from(schema.measurements)
      .where(and(eq(schema.measurements.setId, setId), eq(schema.measurements.field, target.field)));
    if (!value) throw new MeasurementError("FIELD_NOT_FOUND", "Save the value before its photo");
    const [{ n }] = await tx
      .select({ n: count() })
      .from(schema.files)
      .where(and(eq(schema.files.entityType, MEASUREMENT_FILE), eq(schema.files.entityId, value.id)));
    if (n >= MAX_VALUE_PHOTOS)
      throw new MeasurementError("TOO_MANY_PHOTOS", "Too many photos of one value", {
        max: MAX_VALUE_PHOTOS,
      });

    const fileId = randomUUID();
    const s3Key = `jobs/${job.id}/measurements/${fileId}.webp`;
    // The object first: a row never points at nothing. A failed insert leaves an unlisted object only.
    await storage.put(s3Key, image.bytes, image.mime);
    await tx.insert(schema.files).values({
      id: fileId,
      s3Key,
      mime: image.mime,
      sizeBytes: image.bytes.byteLength,
      entityType: MEASUREMENT_FILE,
      entityId: value.id,
      exifStripped: true,
      uploadedBy: actor.personId,
      createdAt: now,
    });
    await tx
      .update(schema.measurements)
      .set({ photoFileId: fileId, updatedAt: now })
      .where(eq(schema.measurements.id, value.id));
    audit.record({
      section: "jobs",
      action: "photo_recorded",
      entityType: "measurement_set",
      entityId: setId,
      summaryRu: `${actorName} добавил(а) фото к замеру «${value.labelRu}» по заказу ${orderNumber(order.number)}`,
      diff: {
        before: { field: value.field, photoFileId: value.photoFileId },
        after: { field: value.field, photoFileId: fileId },
      },
    });
    const [set] = await readSets(tx, { setId });
    return { set, fileId };
  });
}

/**
 * The bytes of the photo shown with a value, or null when the reader may not see its order (row
 * rules), the file is not a measurement's current photo, or it is gone. `files` has no row rules
 * of its own, so a measurement's photo is read only through its measurement, like this.
 */
export async function openMeasurementPhoto(
  db: DbExecutor,
  storage: FileStorage,
  reader: { role: Role; personId: string },
  orderId: string,
  fileId: string,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!UUID.test(fileId)) return null;
  const sets = await readOrderMeasurements(db, reader, orderId);
  if (!sets.some((s) => s.values.some((v) => v.photoFileId === fileId.toLowerCase()))) return null;
  const [file] = await db
    .select({ s3Key: schema.files.s3Key, mime: schema.files.mime })
    .from(schema.files)
    .where(
      and(
        eq(schema.files.id, fileId),
        eq(schema.files.entityType, MEASUREMENT_FILE),
        isNull(schema.files.deletedAt),
      ),
    );
  if (!file) return null;
  const bytes = await storage.get(file.s3Key);
  return bytes ? { bytes, mime: file.mime } : null;
}
