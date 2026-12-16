/**
 * Photos of a job from the installer's phone (B-21b, docs/BACKEND.md §4.4,
 * §10). The picture arrives already made safe by `prepareImage` (WebP,
 * ≤ 2000 px, no EXIF or GPS); this service checks the person and the job the
 * same way Start and Finish do (`lockOwnJob`: an active installer or the
 * owner, their own job, locked), keeps the file in the S3 storage, adds its
 * `files` row and raises the job's count, with the journal entry in the same
 * transaction (invariant 7, ADR 0011: written as `system`).
 *
 * Before photos may be taken until the job is finished (they are optional);
 * after photos between Start and Finish, and they are what Finish counts
 * against `jobs.rules` → `minPhotosAfter`. A stored photo is never replaced or
 * removed from the phone: a wrong one stays in the record (the owner sees both).
 *
 * Reading a photo (`openJobPhoto`) runs under the reader's row scope, so the
 * database's row rules decide which jobs they may see (B-11): an installer
 * only their own, the office every job.
 */
import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import * as schema from "@/db/schema";
import type { Role } from "@/demo/types";
import type { JobProgress, PhotoKind } from "@/features/installer/job-flow";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext, DbExecutor } from "@/server/audit/types";
import type { FileStorage } from "@/server/files";
import type { PreparedImage } from "@/server/files/images";
import { orderNumber } from "@/server/repositories/db/shared";
import { JobFlowError } from "./errors";
import { jobPhotosOf } from "./photo-list";
import { assertWorkable, lockOwnJob, MAX_PHOTOS, progressOf, UUID } from "./service";

export const PHOTO_KINDS: readonly PhotoKind[] = ["before", "after"];

export const isPhotoKind = (value: unknown): value is PhotoKind =>
  typeof value === "string" && (PHOTO_KINDS as readonly string[]).includes(value);

export interface AddedPhoto {
  /** The job as stored, with its photos. */
  job: JobProgress & { id: string };
  fileId: string;
}

/**
 * Stores one photo of the person's job. Throws JobFlowError: NOT_STARTED (an
 * after photo before Start), ALREADY_FINISHED, ORDER_NOT_READY, ORDER_CLOSED,
 * TOO_MANY_PHOTOS, JOB_NOT_FOUND (also another person's job), FORBIDDEN.
 * Call it as the top-level transaction, as `runJobCommand`.
 */
export async function addJobPhoto(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  actor: { personId: string },
  jobId: string,
  kind: PhotoKind,
  image: PreparedImage,
  now: Date = new Date(),
): Promise<AddedPhoto> {
  if (!isPhotoKind(kind)) throw new JobFlowError("INVALID_INPUT", "A photo is before or after the work");
  return withAudit(db, context, async (tx, audit) => {
    const { actorName, job, order } = await lockOwnJob(tx, actor.personId, jobId);
    if (job.finishedAt) throw new JobFlowError("ALREADY_FINISHED", "The job is finished");
    assertWorkable(order);
    if (kind === "after" && !job.startedAt)
      throw new JobFlowError("NOT_STARTED", "Photos after the work come after Start");
    const count = kind === "after" ? job.photosAfter : job.photosBefore;
    if (count >= MAX_PHOTOS)
      throw new JobFlowError("TOO_MANY_PHOTOS", "Too many photos on one job", { max: MAX_PHOTOS });

    const fileId = randomUUID();
    const s3Key = `jobs/${job.id}/${kind}/${fileId}.webp`;
    // The object first: a row never points at nothing. A failed insert leaves an unlisted object only.
    await storage.put(s3Key, image.bytes, image.mime);
    await tx.insert(schema.files).values({
      id: fileId,
      s3Key,
      mime: image.mime,
      sizeBytes: image.bytes.byteLength,
      entityType: "job",
      entityId: job.id,
      kind,
      exifStripped: true,
      uploadedBy: actor.personId,
      createdAt: now,
    });
    const [updated] = await tx
      .update(schema.jobs)
      .set(kind === "after" ? { photosAfter: count + 1 } : { photosBefore: count + 1 })
      .where(eq(schema.jobs.id, job.id))
      .returning();
    const field = kind === "after" ? "photosAfter" : "photosBefore";
    audit.record({
      section: "jobs",
      action: "photo_recorded",
      entityType: "job",
      entityId: job.id,
      summaryRu: `${actorName} добавил(а) фото ${kind === "after" ? "после" : "до"} работы по заказу ${orderNumber(order.number)} (${count + 1})`,
      diff: { before: { [field]: count }, after: { [field]: count + 1, fileId, kind } },
    });
    const photos = (await jobPhotosOf(tx, [job.id])).get(job.id) ?? [];
    return { job: { ...progressOf(updated, order), photos }, fileId };
  });
}

/**
 * The stored bytes of one photo of a job, or null when the reader may not see
 * the job (row rules), the file is not that job's photo, or it is gone.
 */
export async function openJobPhoto(
  db: DbExecutor,
  storage: FileStorage,
  reader: { role: Role; personId: string },
  jobId: string,
  fileId: string,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!UUID.test(jobId) || !UUID.test(fileId)) return null;
  const file = await withRowScope(db, rowScopeOf(reader), async (tx) => {
    const [row] = await tx
      .select({ s3Key: schema.files.s3Key, mime: schema.files.mime })
      .from(schema.files)
      .innerJoin(schema.jobs, eq(schema.jobs.id, schema.files.entityId))
      .where(
        and(
          eq(schema.files.id, fileId),
          eq(schema.files.entityType, "job"),
          eq(schema.jobs.id, jobId),
          isNull(schema.files.deletedAt),
          isNull(schema.jobs.deletedAt),
          // The row rules keep an installer to their own jobs; said here too (invariant 6).
          reader.role === "installer" ? eq(schema.jobs.installerId, reader.personId) : undefined,
        ),
      );
    return row ?? null;
  });
  if (!file) return null;
  const bytes = await storage.get(file.s3Key);
  return bytes ? { bytes, mime: file.mime } : null;
}
