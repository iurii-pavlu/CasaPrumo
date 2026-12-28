/**
 * The gate of job photos in marketing (C-03, docs/BACKEND.md §10): the only
 * code that decides whether a photo may leave the panel. Every feature that
 * picks a job photo for a portfolio, a post or any other public use asks here
 * (the portfolio download now, social posts in D5); none picks a photo by
 * reading `order_photo_consents` on its own (the portfolio also reads it to
 * count the works without consent, which shows no photo).
 *
 * A photo passes when, at this moment,
 * - the client of its order agreed: «да, без имени и адреса» (`anonymous`);
 *   no answer is a «no»;
 * - neither the job, the order nor the client was deleted (a client erased on
 *   request, LGPD, takes the photos out);
 * - the stored picture had its EXIF and GPS removed (B-21b).
 *
 * The answer covers the photo **without the client's name and address**: what
 * leaves with it (a file name, a caption) must hold neither. It covers photos
 * from before and after the work alike; a caller that shows finished work only
 * asks for `kind: "after"`.
 */
import { and, eq, isNull, type SQL } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { PhotoKind } from "@/features/installer/job-flow";
import type { DbExecutor } from "@/server/audit/types";
import { PhotoConsentError } from "./errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The rule as a condition, for a query that lists photos: `files` joined to
 * `jobs`, `orders`, `clients` and `order_photo_consents` with inner joins (an
 * order with no answer falls out of the last one).
 */
export function photoMayBeShown(): SQL {
  return and(
    eq(schema.orderPhotoConsents.answer, "anonymous"),
    eq(schema.files.entityType, "job"),
    eq(schema.files.exifStripped, true),
    isNull(schema.files.deletedAt),
    isNull(schema.jobs.deletedAt),
    isNull(schema.orders.deletedAt),
    isNull(schema.clients.deletedAt),
  )!;
}

/** A photo that passed the gate. */
export interface MarketingPhoto {
  fileId: string;
  jobId: string;
  orderId: string;
  /** The order's number, for the journal. */
  orderNumber: number;
  kind: PhotoKind;
  s3Key: string;
  /** The job is finished: the photo shows the work as it was handed over. */
  finished: boolean;
}

/**
 * The photo `fileId`, if it may leave the panel now; else PhotoConsentError
 * (`PHOTO_NOT_FOUND`, `NO_CONSENT`). Call it in the transaction that uses the
 * photo: the consent row stays locked until its end, so a client's «no» lands
 * either before the check or after the use is in the journal, never between.
 * Reads under the caller's row scope (owner, manager or system). With
 * `only.kind` a photo of the other kind is `PHOTO_NOT_FOUND`.
 */
export async function requireMarketingPhoto(
  tx: DbExecutor,
  fileId: string,
  only: { kind?: PhotoKind } = {},
): Promise<MarketingPhoto> {
  if (!UUID.test(fileId)) throw new PhotoConsentError("PHOTO_NOT_FOUND", "No such photo");
  const [photo] = await tx
    .select({ orderId: schema.jobs.orderId })
    .from(schema.files)
    .innerJoin(schema.jobs, eq(schema.jobs.id, schema.files.entityId))
    .where(
      and(
        eq(schema.files.id, fileId),
        eq(schema.files.entityType, "job"),
        only.kind && eq(schema.files.kind, only.kind),
      ),
    );
  if (!photo) throw new PhotoConsentError("PHOTO_NOT_FOUND", "No such photo");
  // Locked first, then read with the whole rule: an answer changed meanwhile is the one that counts.
  await tx
    .select({ orderId: schema.orderPhotoConsents.orderId })
    .from(schema.orderPhotoConsents)
    .where(eq(schema.orderPhotoConsents.orderId, photo.orderId))
    .for("share");
  const [row] = await tx
    .select({
      fileId: schema.files.id,
      jobId: schema.jobs.id,
      orderId: schema.orders.id,
      orderNumber: schema.orders.number,
      kind: schema.files.kind,
      s3Key: schema.files.s3Key,
      finishedAt: schema.jobs.finishedAt,
    })
    .from(schema.files)
    .innerJoin(schema.jobs, eq(schema.jobs.id, schema.files.entityId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .innerJoin(schema.orderPhotoConsents, eq(schema.orderPhotoConsents.orderId, schema.orders.id))
    .where(and(eq(schema.files.id, fileId), photoMayBeShown()));
  if (!row || (row.kind !== "before" && row.kind !== "after"))
    throw new PhotoConsentError("NO_CONSENT", "The client has not agreed to show this photo");
  const { finishedAt, kind, ...rest } = row;
  return { ...rest, kind, finished: finishedAt !== null };
}
