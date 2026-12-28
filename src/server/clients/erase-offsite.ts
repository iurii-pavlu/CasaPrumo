/**
 * What an erasure (LGPD, C-30) leaves outside this server, and what a restore brings back
 * (C-30b; docs/LGPD.md «Backups»):
 *
 * - `eraseOffsiteCopies`: puts the erased client on the list outside the database, then deletes the
 *   offsite copies of their files. Every 5 minutes by the job `client_erasures_offsite`: the web
 *   app has no access to the offsite bucket.
 * - `repeatErasures`: after a restore from a backup older than an erasure, erases those clients
 *   again. Part of every restore, and `npm run backup -- repeat-erasures`.
 * - `clientsBackAfterRestore`: how many clients on the list are not erased here; the hourly job
 *   `client_files_erase` fails while there are any.
 *
 * The encrypted database backups themselves are not changed: they expire (BACKEND §9).
 * Logs name the client's id only.
 */
import { and, asc, eq, inArray, isNull, ne, notInArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import {
  ERASED_FOLDER,
  offsiteFileBuckets,
  OFFSITE_FILES,
  savedErasureIds,
  savedErasures,
  saveErasure,
  type OffsiteStore,
} from "@/server/backups";
import type { FileStorage } from "@/server/files/storage";
import { orderNumber } from "@/server/repositories/db/shared";
import { eraseClientFiles } from "./erase-files";

export interface ErasedOffsite {
  /** Erasures on the list, with no copy of their files left offsite. */
  done: number;
  /** Encrypted copies deleted by this run. */
  files: number;
  /** Erasures still waiting: the next run takes them again. */
  failed: number;
}

/** Deletes the offsite copies in `folders`, of every storage bucket that was ever copied there. */
async function emptyOffsite(
  store: OffsiteStore,
  buckets: readonly string[],
  folders: readonly string[],
  signal?: AbortSignal,
): Promise<number> {
  let files = 0;
  for (const folder of folders) {
    if (!ERASED_FOLDER.test(folder)) throw new Error("Not a folder of a job or a quote");
    for (const bucket of buckets) {
      const keys = [...(await store.list(`${OFFSITE_FILES}/${bucket}/${folder}`, signal)).keys()];
      await store.delete(keys, signal);
      files += keys.length;
    }
  }
  return files;
}

/** Lists offsite every erasure that is not there yet and deletes the offsite copies of its files. */
export async function eraseOffsiteCopies(
  db: DbExecutor,
  store: OffsiteStore,
  context: AuditContext,
  { now = () => new Date(), signal }: { now?: () => Date; signal?: AbortSignal } = {},
): Promise<ErasedOffsite> {
  const waiting = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        id: schema.clientErasures.id,
        clientId: schema.clientErasures.clientId,
        erasedAt: schema.clientErasures.erasedAt,
        folders: schema.clientErasures.filePrefixes,
      })
      .from(schema.clientErasures)
      .where(isNull(schema.clientErasures.offsiteErasedAt))
      .orderBy(asc(schema.clientErasures.erasedAt)),
  );
  const result: ErasedOffsite = { done: 0, files: 0, failed: 0 };
  if (waiting.length === 0) return result;
  const buckets = await offsiteFileBuckets(store, signal);
  for (const erasure of waiting) {
    try {
      // The list first: without it a restore would bring the person back.
      await saveErasure(store, erasure, signal);
      const files = await emptyOffsite(store, buckets, erasure.folders, signal);
      result.files += files;
      await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        await tx
          .update(schema.clientErasures)
          .set({ offsiteErasedAt: now(), offsiteFilesErased: files })
          .where(
            and(eq(schema.clientErasures.id, erasure.id), isNull(schema.clientErasures.offsiteErasedAt)),
          );
        audit.record({
          section: "orders",
          action: "delete",
          entityType: "client",
          entityId: erasure.clientId,
          summaryRu: `Копии файлов удалённого клиента (LGPD) убраны из внешнего хранилища: ${files}`,
          diff: { after: { offsiteFilesErased: files } },
        });
      });
      result.done += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`[lgpd] erased client ${erasure.clientId} not done offsite yet:`, (error as Error).name);
    }
  }
  return result;
}

export interface RepeatedErasures {
  /** Erasures on the list outside the database. */
  listed: number;
  /** Clients this database had again, erased now. */
  repeated: number;
  /** Their orders that the backup shows open (`#0142`): the owner closes them again. */
  openOrders: string[];
  /** Erasures whose files could not all be removed; the jobs of the worker go on. */
  filesLeft: number;
}

/**
 * Erases again every client on the list that this database holds as a live one. Runs as the owner of
 * the tables (the restore's login), so the rules that ask the person first do not apply: the client
 * was erased already, and an order or a case that the backup shows open does not bring them back.
 * Safe to repeat. Throws when the list cannot be read or a client cannot be erased.
 */
export async function repeatErasures(
  db: DbExecutor,
  store: OffsiteStore,
  storage: FileStorage | null,
  context: AuditContext,
  signal?: AbortSignal,
): Promise<RepeatedErasures> {
  const list = await savedErasures(store, signal);
  const result: RepeatedErasures = { listed: list.length, repeated: 0, openOrders: [], filesLeft: 0 };
  if (list.length === 0) return result;
  const buckets = await offsiteFileBuckets(store, signal);
  for (const { clientId, erasedAt, folders } of list) {
    // In the system's scope: a login that row-level security applies to must see the client here and be
    // refused below, not find nobody and report that all is well.
    const [found] = await withRowScope(db, systemScope, (tx) =>
      tx
        .select({ deletedAt: schema.clients.deletedAt })
        .from(schema.clients)
        .where(eq(schema.clients.id, clientId)),
    );
    if (found?.deletedAt) continue;
    if (found) {
      const open = await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        await tx
          .select({ id: schema.orders.id })
          .from(schema.orders)
          .where(eq(schema.orders.clientId, clientId))
          .orderBy(asc(schema.orders.id))
          .for("update");
        // The database empties every linked row, as the first time (migration 0054).
        await tx
          .update(schema.clients)
          .set({ deletedAt: erasedAt, updatedAt: new Date() })
          .where(and(eq(schema.clients.id, clientId), isNull(schema.clients.deletedAt)));
        const stillOpen = await openOrdersOf(tx, clientId);
        audit.record({
          section: "orders",
          action: "delete",
          entityType: "client",
          entityId: clientId,
          summaryRu: `Персональные данные клиента удалены повторно после восстановления из бэкапа (LGPD)${stillOpen.length > 0 ? `. Закройте заказы: ${stillOpen.join(", ")}` : ""}`,
          diff: { after: { erased: true, erasedAt: erasedAt.toISOString(), openOrders: stillOpen } },
        });
        return stillOpen;
      });
      result.repeated += 1;
      result.openOrders.push(...open);
    }
    // Also folders this database does not know: a visit planned after the backup was made.
    try {
      for (const folder of folders)
        for (const key of (await storage?.list(folder)) ?? []) await storage?.delete(key);
      await emptyOffsite(store, buckets, folders, signal);
    } catch (error) {
      result.filesLeft += 1;
      console.error(`[lgpd] files of erased client ${clientId} not removed yet:`, (error as Error).name);
    }
  }
  if (storage) result.filesLeft += (await eraseClientFiles(db, storage, context)).failed;
  result.filesLeft += (await eraseOffsiteCopies(db, store, context, { signal })).failed;
  return result;
}

/** Numbers of the client's orders that are open or have an unresolved case. */
async function openOrdersOf(tx: DbExecutor, clientId: string): Promise<string[]> {
  const mine = and(eq(schema.orders.clientId, clientId), isNull(schema.orders.deletedAt));
  const open = await tx
    .select({ number: schema.orders.number })
    .from(schema.orders)
    .where(and(mine, notInArray(schema.orders.status, ["paid", "lost"])));
  const inCase = await tx
    .select({ number: schema.orders.number })
    .from(schema.cases)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.cases.orderId))
    .where(and(mine, ne(schema.cases.status, "resolved"), isNull(schema.cases.deletedAt)));
  return [...new Set([...open, ...inCase].map((o) => o.number))].sort((a, b) => a - b).map(orderNumber);
}

/** Clients on the list that this database holds as live ones: a restore whose last step did not run. */
export async function clientsBackAfterRestore(
  db: DbExecutor,
  store: OffsiteStore,
  signal?: AbortSignal,
): Promise<number> {
  const ids = await savedErasureIds(store, signal);
  if (ids.length === 0) return 0;
  const back = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ id: schema.clients.id })
      .from(schema.clients)
      .where(and(inArray(schema.clients.id, ids), isNull(schema.clients.deletedAt))),
  );
  return back.length;
}
