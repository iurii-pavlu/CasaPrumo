/**
 * The closed archive of an erased client (LGPD, C-30c; docs/LGPD.md «Archive»; the owner's word of
 * Dec 28: «Архивируй на сервере и храни 5 лет»). The photos of the visits and the messages sent to the
 * client are kept five years after the erasure, to answer a claim (art. 7 VI), and for nothing else:
 *
 * - They leave every table at the erasure, as before. The archive is in the file storage, sealed
 *   (`archive-store.ts`); the database knows only that there is one, and until when
 *   (`client_archives`, migration 0056).
 * - It is found by the number of an order: the closed orders stay in the books.
 * - Only the active owner opens one, for one of the reasons of `ARCHIVE_REASONS`. The database writes
 *   the opening itself (`open_client_archive`), the journal has an entry, and the opening lets this
 *   person read for half an hour.
 * - The job `client_archives_expire` deletes it on its day, here and offsite (`archive-expire.ts`).
 */
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { CityId } from "@/demo/types";
import type { ArchiveListItem, ArchiveReason } from "@/features/client-archives/archive";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { archiveUntil } from "@/server/backups/erasure-list";
import { orderNumber } from "@/server/repositories/db/shared";
import {
  photosOf,
  readPhoto,
  readRecord,
  type ArchivedPhoto,
  type ArchiveRecord,
  type ArchiveStore,
} from "./archive-store";

/** How long an opening lets its person read. */
const OPEN_MINUTES = 30;

/** Files of a visit: its photos before and after, and those of its measurements. */
const VISIT_FILES = ["job", "measurement"];

/** The photos of the visits of `orderIds`, each with its order. */
export const visitPhotos = (tx: DbExecutor, orderIds: readonly string[]) =>
  tx
    .select({
      key: schema.files.s3Key,
      mime: schema.files.mime,
      kind: schema.files.kind,
      takenAt: schema.files.createdAt,
      orderNumber: schema.orders.number,
    })
    .from(schema.files)
    .innerJoin(schema.jobs, sql`${schema.files.s3Key} like 'jobs/' || ${schema.jobs.id} || '/%'`)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.jobs.orderId))
    .where(
      and(
        inArray(schema.orders.id, [...orderIds]),
        inArray(schema.files.entityType, VISIT_FILES),
        isNull(schema.files.deletedAt),
      ),
    )
    .orderBy(asc(schema.files.createdAt), asc(schema.files.s3Key));

/** What there is to keep of a client, read before the erasure; null when there is nothing. */
export async function gatherArchive(
  tx: DbExecutor,
  clientId: string,
  erasedAt: Date,
): Promise<ArchiveRecord | null> {
  const [client] = await tx
    .select({ name: schema.clients.name, phone: schema.clients.phoneE164 })
    .from(schema.clients)
    .where(and(eq(schema.clients.id, clientId), isNull(schema.clients.deletedAt)));
  if (!client) return null;
  const orders = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      createdAt: schema.orders.createdAt,
    })
    .from(schema.orders)
    .where(eq(schema.orders.clientId, clientId))
    .orderBy(asc(schema.orders.number));
  const messages = await tx
    .select({
      orderNumber: schema.orders.number,
      kind: schema.messageQueue.kind,
      text: schema.messageQueue.renderedText,
      status: schema.messageQueue.status,
      preparedAt: schema.messageQueue.createdAt,
      sentAt: schema.messageQueue.sentMarkedAt,
    })
    .from(schema.messageQueue)
    .leftJoin(schema.orders, eq(schema.orders.id, schema.messageQueue.orderId))
    .where(eq(schema.messageQueue.clientId, clientId))
    .orderBy(asc(schema.messageQueue.createdAt));
  const ids = orders.map((o) => o.id);
  const photos = ids.length > 0 ? await visitPhotos(tx, ids) : [];
  if (messages.length === 0 && photos.length === 0) return null;
  return {
    version: 1,
    clientId,
    erasedAt: erasedAt.toISOString(),
    name: client.name,
    phone: client.phone,
    orders: orders.map((o) => ({
      number: o.number,
      status: o.status,
      createdAt: o.createdAt.toISOString(),
    })),
    messages: messages.map((m) => ({
      ...m,
      preparedAt: m.preparedAt.toISOString(),
      sentAt: m.sentAt?.toISOString() ?? null,
    })),
    photos: photos.map((p) => ({
      ...p,
      kind: p.kind ?? "measurement",
      takenAt: p.takenAt.toISOString(),
    })),
  };
}

/** Notes that there is an archive. Only for a client erased in this transaction or before. */
export async function addArchiveRow(
  tx: DbExecutor,
  clientId: string,
  erasedAt: Date,
  messages: number | null,
): Promise<void> {
  await tx
    .insert(schema.clientArchives)
    .values({ clientId, erasedAt, keepUntil: archiveUntil(erasedAt), messages })
    .onConflictDoNothing();
}

/** Whether the client is not erased: nobody may drop the archive of one who is. */
export async function isLive(db: DbExecutor, clientId: string): Promise<boolean> {
  const [client] = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ deletedAt: schema.clients.deletedAt })
      .from(schema.clients)
      .where(eq(schema.clients.id, clientId)),
  );
  return client !== undefined && client.deletedAt === null;
}

/** Of these clients, the ones whose archive is still kept (or waits to be deleted). */
export async function keptArchives(db: DbExecutor, clientIds: readonly string[]): Promise<Set<string>> {
  if (clientIds.length === 0) return new Set();
  const rows = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ clientId: schema.clientArchives.clientId })
      .from(schema.clientArchives)
      .where(
        and(
          inArray(schema.clientArchives.clientId, [...clientIds]),
          isNull(schema.clientArchives.destroyedAt),
        ),
      ),
  );
  return new Set(rows.map((r) => r.clientId));
}

export type ArchiveErrorCode = "FORBIDDEN" | "NOT_FOUND" | "CLOSED";

export class ArchiveError extends Error {
  readonly code: ArchiveErrorCode;
  constructor(code: ArchiveErrorCode, message: string) {
    super(message);
    this.name = "ArchiveError";
    this.code = code;
  }
}

/** The active owner, with their row scope set on `tx`. */
async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new ArchiveError("FORBIDDEN", "Only the active owner opens an archive");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

/** Every archive, the newest erasure first. No personal data. Call it in a transaction. */
export async function listArchives(tx: DbExecutor, actorId: string): Promise<ArchiveListItem[]> {
  await assertOwner(tx, actorId);
  const { clientArchives, clientArchiveOpenings, orders, cities, users } = schema;
  const archives = await tx
    .select()
    .from(clientArchives)
    .orderBy(sql`${clientArchives.erasedAt} desc`);
  const ids = archives.map((a) => a.clientId);
  if (ids.length === 0) return [];
  const theirs = await tx
    .select({
      clientId: orders.clientId,
      number: orders.number,
      createdAt: orders.createdAt,
      amountCents: orders.finalAmountCents,
      citySlug: cities.slug,
    })
    .from(orders)
    .innerJoin(cities, eq(cities.id, orders.cityId))
    .where(inArray(orders.clientId, ids))
    .orderBy(asc(orders.number));
  const openings = await tx
    .select({
      clientId: clientArchiveOpenings.clientId,
      at: clientArchiveOpenings.openedAt,
      by: users.name,
      reason: clientArchiveOpenings.reason,
    })
    .from(clientArchiveOpenings)
    .innerJoin(users, eq(users.id, clientArchiveOpenings.openedBy))
    .orderBy(sql`${clientArchiveOpenings.openedAt} desc`);
  return archives.map((a) => ({
    clientId: a.clientId,
    erasedAt: a.erasedAt.toISOString(),
    keepUntil: a.keepUntil.toISOString(),
    destroyedAt: a.destroyedAt?.toISOString() ?? null,
    messages: a.messages,
    photos: a.photos,
    orders: theirs
      .filter((o) => o.clientId === a.clientId)
      .map((o) => ({
        label: orderNumber(o.number),
        createdAt: o.createdAt.toISOString(),
        amountCents: o.amountCents,
        citySlug: o.citySlug as CityId,
      })),
    openings: openings
      .filter((o) => o.clientId === a.clientId)
      .map((o) => ({ at: o.at.toISOString(), by: o.by, reason: o.reason as ArchiveReason })),
  }));
}

const reasonRu: Record<ArchiveReason, string> = {
  claim: "претензия к работе",
  payment: "спор об оплате",
  authority: "запрос суда, Procon или другого органа",
  client_request: "клиент попросил свои данные",
};

/**
 * Opens an archive for `actorId`: writes who and why, and answers the id to read it with. Nothing is
 * read before this is committed, so there is no reading without its entry.
 */
export async function openArchive(
  db: DbExecutor,
  context: AuditContext,
  actorId: string,
  clientId: string,
  reason: ArchiveReason,
): Promise<string> {
  return withAudit(db, context, async (tx, audit) => {
    await assertOwner(tx, actorId);
    const [archive] = await tx
      .select({ keepUntil: schema.clientArchives.keepUntil })
      .from(schema.clientArchives)
      .where(
        and(
          eq(schema.clientArchives.clientId, clientId),
          isNull(schema.clientArchives.destroyedAt),
          gt(schema.clientArchives.keepUntil, sql`now()`),
        ),
      );
    if (!archive) throw new ArchiveError("NOT_FOUND", "No such archive");
    const { rows } = await tx.execute<{ id: string }>(
      sql`select open_client_archive(${clientId}::uuid, ${reason}) as id`,
    );
    const orders = await tx
      .select({ number: schema.orders.number })
      .from(schema.orders)
      .where(eq(schema.orders.clientId, clientId))
      .orderBy(asc(schema.orders.number));
    const labels = orders.map((o) => orderNumber(o.number));
    audit.record({
      section: "orders",
      action: "archive_open",
      entityType: "client_archive",
      entityId: clientId,
      summaryRu: `Открыт архив удалённого клиента (LGPD), заказы: ${labels.join(", ") || "нет"}. Причина: ${reasonRu[reason]}`,
      diff: { after: { reason, orders: labels, opening: rows[0]!.id } },
    });
    return rows[0]!.id;
  });
}

/** The client of an opening that still lets `actorId` read; else throws `CLOSED`. */
async function openedClient(db: DbExecutor, actorId: string, openingId: string): Promise<string> {
  const { clientArchives, clientArchiveOpenings } = schema;
  return db.transaction(async (tx) => {
    await assertOwner(tx, actorId);
    const [found] = await tx
      .select({ clientId: clientArchiveOpenings.clientId })
      .from(clientArchiveOpenings)
      .innerJoin(clientArchives, eq(clientArchives.clientId, clientArchiveOpenings.clientId))
      .where(
        and(
          eq(clientArchiveOpenings.id, openingId),
          eq(clientArchiveOpenings.openedBy, actorId),
          gt(clientArchiveOpenings.openedAt, sql`now() - make_interval(mins => ${OPEN_MINUTES})`),
          isNull(clientArchives.destroyedAt),
          gt(clientArchives.keepUntil, sql`now()`),
        ),
      );
    if (!found) throw new ArchiveError("CLOSED", "The archive is closed again");
    return found.clientId;
  });
}

/** The messages and the list of photos of an opened archive. */
export async function readArchive(
  db: DbExecutor,
  store: ArchiveStore,
  actorId: string,
  openingId: string,
): Promise<ArchiveRecord> {
  const record = await readRecord(store, await openedClient(db, actorId, openingId));
  if (!record) throw new ArchiveError("NOT_FOUND", "The archive is not in the file storage");
  return { ...record, photos: await photosOf(store.storage, record) };
}

/** One photo of an opened archive, by its place in the list of `readArchive`. */
export async function readArchivedPhoto(
  db: DbExecutor,
  store: ArchiveStore,
  actorId: string,
  openingId: string,
  index: number,
): Promise<{ photo: ArchivedPhoto; bytes: Buffer } | null> {
  const clientId = await openedClient(db, actorId, openingId);
  const record = await readRecord(store, clientId);
  const photo = record && (await photosOf(store.storage, record))[index];
  const bytes = photo ? await readPhoto(store, clientId, photo.key) : null;
  return photo && bytes ? { photo, bytes } : null;
}
