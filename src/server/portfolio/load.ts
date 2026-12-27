/**
 * Marketing → «Портфолио» (S-16, C-03, docs/BACKEND.md §10): the after-photos
 * of finished jobs whose client agreed. Which photos these are is decided by
 * the gate alone (`src/server/photo-consent/gate.ts`); the download of one of
 * them (`./export.ts`) asks it again.
 */
import { and, asc, eq, exists, isNotNull, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { PortfolioData, PortfolioPhoto } from "@/features/portfolio/data";
import type { DbExecutor } from "@/server/audit/types";
import { photoMayBeShown } from "@/server/photo-consent/gate";
import { citySlugs, localDate, orderNumber, typed } from "@/server/repositories/db/shared";

/** The portfolio, newest work first. Read under the row scope of the owner or a manager. */
export async function loadPortfolio(db: DbExecutor): Promise<PortfolioData> {
  const cities = await citySlugs(db);
  const rows = await db
    .select({
      fileId: schema.files.id,
      kind: schema.files.kind,
      jobId: schema.jobs.id,
      number: schema.orders.number,
      title: schema.orders.title,
      cityId: schema.orders.cityId,
      finishedAt: schema.jobs.finishedAt,
    })
    .from(schema.files)
    .innerJoin(schema.jobs, eq(schema.jobs.id, schema.files.entityId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .innerJoin(schema.orderPhotoConsents, eq(schema.orderPhotoConsents.orderId, schema.orders.id))
    .where(and(photoMayBeShown(), isNotNull(schema.files.kind), isNotNull(schema.jobs.finishedAt)))
    .orderBy(asc(schema.files.createdAt), asc(schema.files.id));

  type Work = Omit<PortfolioData["works"][number], "finishedOn" | "photos"> & {
    finishedAt: Date;
    photos: PortfolioPhoto[];
  };
  const byOrder = new Map<number, Work>();
  for (const row of rows) {
    const work = byOrder.get(row.number) ?? {
      orderNumber: orderNumber(row.number),
      cityId: cities.get(row.cityId) ?? "blumenau",
      title: typed(row.title),
      finishedAt: row.finishedAt!,
      photos: [],
      hasBefore: false,
    };
    if (row.finishedAt! > work.finishedAt) work.finishedAt = row.finishedAt!;
    if (row.kind === "after") work.photos.push({ fileId: row.fileId, jobId: row.jobId });
    else work.hasBefore = true;
    byOrder.set(row.number, work);
  }
  const works = [...byOrder.values()]
    .filter((w) => w.photos.length > 0)
    .sort((a, b) => b.finishedAt.getTime() - a.finishedAt.getTime())
    .map(({ finishedAt, ...w }) => ({ ...w, finishedOn: localDate(finishedAt) }));

  // Finished works with photos that stay private: worth asking the client, so the screen counts them.
  const [rest] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .leftJoin(schema.orderPhotoConsents, eq(schema.orderPhotoConsents.orderId, schema.orders.id))
    .where(
      and(
        isNull(schema.orders.deletedAt),
        isNull(schema.clients.deletedAt),
        sql`${schema.orderPhotoConsents.answer} is distinct from 'anonymous'`,
        exists(
          db
            .select({ one: sql`1` })
            .from(schema.jobs)
            .innerJoin(
              schema.files,
              and(
                eq(schema.files.entityType, "job"),
                eq(schema.files.entityId, schema.jobs.id),
                eq(schema.files.kind, "after"),
                isNull(schema.files.deletedAt),
              ),
            )
            .where(
              and(
                eq(schema.jobs.orderId, schema.orders.id),
                isNull(schema.jobs.deletedAt),
                isNotNull(schema.jobs.finishedAt),
              ),
            ),
        ),
      ),
    );
  return { works, withoutConsent: rest?.n ?? 0, onServer: true };
}
