/**
 * The download of one portfolio photo (C-03, docs/BACKEND.md §8.1, §10): the
 * gate is asked again inside the transaction that writes the `export` entry.
 */
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { portfolioFileName } from "@/features/portfolio/data";
import { canDownloadPortfolio } from "@/lib/permissions";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { auditedExport } from "@/server/audit/export";
import type { AuditContext, DbExecutor } from "@/server/audit/types";
import type { FileStorage } from "@/server/files";
import { jpegOf } from "@/server/files/images";
import { PhotoConsentError } from "@/server/photo-consent/errors";
import { requireMarketingPhoto } from "@/server/photo-consent/gate";
import { orderNumber } from "@/server/repositories/db/shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One after-photo as a JPEG to post, for the active owner. The person, the
 * client's consent and the finished job are checked in the transaction that
 * writes the `export` entry, and the picture leaves only once that entry is
 * committed. Throws PhotoConsentError.
 */
export async function exportPortfolioPhoto(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  actorId: string,
  fileId: string,
): Promise<{ bytes: Uint8Array; fileName: string }> {
  if (!UUID.test(fileId)) throw new PhotoConsentError("PHOTO_NOT_FOUND", "No such photo");
  const file = await auditedExport(
    db,
    context,
    { section: "marketing", entityType: "portfolio_photo", fileName: fileId, format: "jpeg" },
    async (tx) => {
      const [actor] = await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, actorId));
      if (!actor || actor.status !== "active" || !canDownloadPortfolio(actor.role))
        throw new PhotoConsentError("FORBIDDEN", "Only the active owner takes a photo out of the panel");
      await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));

      const photo = await requireMarketingPhoto(tx, fileId);
      // The portfolio holds finished work only: never a photo from before or halfway.
      if (photo.kind !== "after" || !photo.finished)
        throw new PhotoConsentError("PHOTO_NOT_FOUND", "Not a photo of the portfolio");
      const stored = await storage.get(photo.s3Key);
      if (!stored) throw new PhotoConsentError("PHOTO_NOT_FOUND", "The stored picture is gone");

      // Its place among the job's after-photos, as the screen numbers them.
      const siblings = await tx
        .select({ id: schema.files.id })
        .from(schema.files)
        .innerJoin(schema.jobs, eq(schema.jobs.id, schema.files.entityId))
        .where(
          and(
            eq(schema.files.entityType, "job"),
            eq(schema.files.kind, "after"),
            eq(schema.jobs.orderId, photo.orderId),
            isNotNull(schema.jobs.finishedAt),
            isNull(schema.jobs.deletedAt),
            isNull(schema.files.deletedAt),
          ),
        )
        .orderBy(asc(schema.files.createdAt), asc(schema.files.id));
      const label = orderNumber(photo.orderNumber);
      const fileName = portfolioFileName(label, siblings.findIndex((s) => s.id === fileId) + 1);
      return {
        content: { bytes: await jpegOf(stored), fileName },
        rowCount: 1,
        summaryRu: `Скачано фото работы по заказу ${label} для портфолио (согласие клиента: да, без имени и адреса)`,
        details: { fileName, orderNumber: label, jobId: photo.jobId },
      };
    },
  );
  return file.content;
}
