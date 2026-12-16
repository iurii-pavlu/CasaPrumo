/**
 * The photos of jobs as the screens list them (B-21b): the stored files of
 * kind `before` / `after`, oldest first. Only ids and kinds: the picture
 * itself is read through `/api/jobs/<job>/photos/<file>`, which checks the
 * reader again. Callers pass job ids the reader may already see.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { JobPhoto } from "@/features/installer/job-flow";
import type { DbExecutor } from "@/server/audit/types";

export async function jobPhotosOf(
  db: DbExecutor,
  jobIds: readonly string[],
): Promise<Map<string, JobPhoto[]>> {
  const byJob = new Map<string, JobPhoto[]>();
  if (jobIds.length === 0) return byJob;
  const rows = await db
    .select({ id: schema.files.id, jobId: schema.files.entityId, kind: schema.files.kind })
    .from(schema.files)
    .where(
      and(
        eq(schema.files.entityType, "job"),
        inArray(schema.files.entityId, [...jobIds]),
        isNull(schema.files.deletedAt),
      ),
    )
    .orderBy(asc(schema.files.createdAt), asc(schema.files.id));
  for (const row of rows) {
    if (!row.jobId || (row.kind !== "before" && row.kind !== "after")) continue;
    const list = byJob.get(row.jobId) ?? [];
    list.push({ id: row.id, kind: row.kind });
    byJob.set(row.jobId, list);
  }
  return byJob;
}
