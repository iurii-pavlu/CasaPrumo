/**
 * What an erasure (LGPD, C-30) leaves outside this server, and what a restore brings back
 * (C-30b; docs/LGPD.md «Backups»):
 *
 * - `eraseOffsiteCopies`: puts the erased client on the list outside the database, then deletes the
 *   offsite copies of their files. Every 5 minutes by the job `client_erasures_offsite`: the web
 *   app has no access to the offsite bucket.
 * - `repeatErasures`: after a restore from a backup older than an erasure, erases those clients
 *   again. Part of every restore, and `npm run backup -- repeat-erasures`.
 * - `checkErasureList`: every hour (job `client_files_erase`) puts back what the list lacks and finds
 *   clients on it who are not erased here.
 *
 * The photos and messages kept in a closed archive (C-30c, `archive.ts`) go the same way: they are
 * copied offsite first, then the copies of the visits' files go; a restore puts them back into the
 * archive; and the five years end on the same day whatever was restored.
 *
 * An erasure cannot be undone, so it is repeated only when it is certain: the entry was made on this
 * panel (`erasedHere`) and this database was restored after it. Any other entry changes nothing and
 * is reported, for a person to decide.
 *
 * The encrypted database backups themselves are not changed: they expire (BACKEND §9).
 * Logs name the client's id only.
 */
import { and, asc, desc, eq, isNotNull, isNull, lt, ne, notInArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import {
  AGE_SUFFIX,
  archiveFolder,
  archiveUntil,
  ERASED_FOLDER,
  erasedFolders,
  erasedHere,
  filesOffsiteKey,
  foldersOfErasure,
  isPracticeCopy,
  keepErasureList,
  offsiteFileBuckets,
  OFFSITE_FILES,
  readErasureList,
  saveErasure,
  thisPanel,
  type ArchiveCopier,
  type ErasureList,
  type ErasurePanel,
  type OffsiteStore,
  type SavedErasure,
} from "@/server/backups";
import type { FileStorage } from "@/server/files/storage";
import { orderNumber } from "@/server/repositories/db/shared";
import { addArchiveRow, gatherArchive, keptArchives } from "./archive";
import { destroyExpiredArchives } from "./archive-expire";
import { archivedKey, archiveStore, recordKey, writeRecord } from "./archive-store";
import { emptyFolder, eraseClientFiles } from "./erase-files";

export interface ErasedOffsite {
  /** Erasures on the list, with no copy of their files left offsite. */
  done: number;
  /** Encrypted copies deleted by this run. */
  files: number;
  /** Erasures on the list whose closed archive is not all offsite yet: their copies stay until then. */
  waiting: number;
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

/**
 * Whether every photo of a visit that is offsite in `folders` is in the client's archive there too. If
 * not, the copy is the only one left (files not restored yet on a new server): it must stay.
 */
async function photosArchived(
  store: OffsiteStore,
  buckets: readonly string[],
  clientId: string,
  folders: readonly string[],
  signal?: AbortSignal,
): Promise<boolean> {
  const archived = new Set<string>();
  for (const bucket of buckets) {
    const prefix = `${OFFSITE_FILES}/${bucket}/`;
    for (const key of (await store.list(prefix + archiveFolder(clientId), signal)).keys())
      archived.add(key.slice(prefix.length));
  }
  for (const folder of folders.filter((f) => f.startsWith("jobs/")))
    for (const bucket of buckets) {
      const prefix = `${OFFSITE_FILES}/${bucket}/`;
      for (const copy of (await store.list(prefix + folder, signal)).keys()) {
        const key = copy.slice(prefix.length, -AGE_SUFFIX.length);
        if (!archived.has(archivedKey(clientId, key) + AGE_SUFFIX)) return false;
      }
    }
  return true;
}

type Env = Record<string, string | undefined>;

/**
 * Lists offsite every erasure that is not there yet and deletes the offsite copies of its files; those
 * of a client with a closed archive only once `copyArchive` says that the archive is offsite. On a
 * copy of the server's database (a PC) they wait: practising there must not reach the server's list.
 */
export async function eraseOffsiteCopies(
  db: DbExecutor,
  store: OffsiteStore,
  context: AuditContext,
  {
    now = () => new Date(),
    copyArchive = null,
    env,
    signal,
  }: { now?: () => Date; copyArchive?: ArchiveCopier | null; env?: Env; signal?: AbortSignal } = {},
): Promise<ErasedOffsite> {
  const waiting = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        id: schema.clientErasures.id,
        clientId: schema.clientErasures.clientId,
        erasedAt: schema.clientErasures.erasedAt,
        folders: schema.clientErasures.filePrefixes,
        filesErasedAt: schema.clientErasures.filesErasedAt,
        archiveUntil: schema.clientArchives.keepUntil,
      })
      .from(schema.clientErasures)
      .leftJoin(schema.clientArchives, eq(schema.clientArchives.clientId, schema.clientErasures.clientId))
      .where(isNull(schema.clientErasures.offsiteErasedAt))
      .orderBy(asc(schema.clientErasures.erasedAt)),
  );
  const result: ErasedOffsite = { done: 0, files: 0, waiting: 0, failed: 0 };
  if (waiting.length === 0) return result;
  const here = await thisPanel(db, env);
  if (await isPracticeCopy(store, here, signal)) return result;
  const buckets = await offsiteFileBuckets(store, signal);
  for (const erasure of waiting) {
    try {
      // The list first: without it a restore would bring the person back.
      const { entry } = await saveErasure(
        store,
        here,
        { ...erasure, archived: erasure.archiveUntil !== null },
        signal,
      );
      if (erasure.archiveUntil && erasure.archiveUntil > now()) {
        const offsite =
          erasure.filesErasedAt !== null &&
          (await copyArchive?.(erasure.clientId, signal)) &&
          (await photosArchived(store, buckets, erasure.clientId, entry.folders, signal));
        if (!offsite) {
          // The photos went into the archive a day ago and it is still not offsite: somebody must look.
          if (erasure.filesErasedAt && now().getTime() - erasure.filesErasedAt.getTime() > 24 * 3_600_000)
            result.failed += 1;
          else result.waiting += 1;
          continue;
        }
      }
      const files = await emptyOffsite(store, buckets, entry.folders, signal);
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

/** A list last compared with the database this much before the backup's last change is an old one. */
const LIST_BEHIND_MS = 3 * 3_600_000;

interface Restores {
  /** When this database was last restored from a backup, by its journal. */
  last: Date | null;
  /** The newest thing the restored backup holds. */
  heldUntil: Date | null;
}

/** `recordRestore` (scripts/backup.mts) writes the `restore` entry before the erasures are repeated. */
async function restoresOf(db: DbExecutor): Promise<Restores> {
  const { auditEvents } = schema;
  const [last] = await db
    .select({ at: auditEvents.occurredAt, seq: auditEvents.seq })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, "restore"), eq(auditEvents.entityType, "backup")))
    .orderBy(desc(auditEvents.seq))
    .limit(1);
  if (!last) return { last: null, heldUntil: null };
  const [held] = await db
    .select({ at: auditEvents.occurredAt })
    .from(auditEvents)
    .where(lt(auditEvents.seq, last.seq))
    .orderBy(desc(auditEvents.seq))
    .limit(1);
  return { last: last.at, heldUntil: held?.at ?? null };
}

const clientState = async (db: DbExecutor, clientId: string): Promise<"live" | "erased" | "unknown"> => {
  // In the system's scope: a login that row-level security applies to must see the client here and be
  // refused later, not find nobody and report that all is well.
  const [found] = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ deletedAt: schema.clients.deletedAt })
      .from(schema.clients)
      .where(eq(schema.clients.id, clientId)),
  );
  return !found ? "unknown" : found.deletedAt ? "erased" : "live";
};

/** When the client was erased, if this database lost that erasure with a restore; else null. */
function lostErasure(entry: SavedErasure, here: ErasurePanel, restores: Restores): Date | null {
  const erasedAt = erasedHere(entry, here);
  return erasedAt && restores.last && restores.last > erasedAt ? erasedAt : null;
}

const notCertain = (clientId: string, orders: readonly string[]) =>
  `Client ${clientId} is on the list of erased clients but live in this database${orders.length > 0 ? ` (orders ${orders.join(", ")})` : ""}, and the entry is not from this panel or no restore explains it. Nothing of theirs was changed: see docs/RUNBOOK_RESTORE.md, «On the list but live»`;
const unreadable = (clientId: string) =>
  `The entry of client ${clientId} on the list of erased clients cannot be read (erasures/${clientId}.json)`;
const unexpected = (key: string) => `Unexpected object in the list of erased clients: ${key}`;

export interface RepeatedErasures {
  /** Erasures on the list outside the database. */
  listed: number;
  /** Clients this database had again, erased now. */
  repeated: number;
  /** Their orders that the backup shows open (`#0142`): the owner closes them again. */
  openOrders: string[];
  /** Erasures whose files could not all be removed; the jobs of the worker go on. */
  filesLeft: number;
  /** What a person has to look at: the restore is not finished while there is any. */
  problems: string[];
}

/** Where the closed archives are while a restore repeats the erasures. */
interface ArchivePlaces {
  storage: FileStorage | null;
  store: OffsiteStore;
  buckets: readonly string[];
  env?: Env;
  signal?: AbortSignal;
}

/** Whether the record of the client's archive is still in the storage or offsite. */
async function archiveThere(clientId: string, places: ArchivePlaces): Promise<boolean> {
  const key = recordKey(clientId);
  if ((await places.storage?.list(key))?.includes(key)) return true;
  for (const bucket of places.buckets) {
    const copy = filesOffsiteKey(bucket, key);
    if ((await places.store.list(copy, places.signal)).has(copy)) return true;
  }
  return false;
}

/**
 * Erases one client again, as the first time (the database empties every linked row, migration 0054).
 * `archived`: their photos and messages were kept then, so they are kept again until the same day. The
 * archive made then is the fuller one; only when it is nowhere is it made anew from this backup.
 */
async function eraseAgain(
  db: DbExecutor,
  context: AuditContext,
  clientId: string,
  erasedAt: Date,
  archived: boolean,
  places: ArchivePlaces,
): Promise<string[]> {
  const anew = archived && !(await archiveThere(clientId, places));
  return withAudit(db, context, async (tx, audit) => {
    await setRowScope(tx, systemScope);
    await tx
      .select({ id: schema.orders.id })
      .from(schema.orders)
      .where(eq(schema.orders.clientId, clientId))
      .orderBy(asc(schema.orders.id))
      .for("update");
    const record = anew ? await gatherArchive(tx, clientId, erasedAt) : null;
    const target = record && archiveStore(places.storage, places.env);
    if (record && !target) throw new Error("ArchiveStorageMissing");
    await tx
      .update(schema.clients)
      .set({ deletedAt: erasedAt, updatedAt: new Date() })
      .where(and(eq(schema.clients.id, clientId), isNull(schema.clients.deletedAt)));
    if (record || (archived && !anew))
      await addArchiveRow(tx, clientId, erasedAt, record?.messages.length ?? null);
    const open = await openOrdersOf(tx, clientId);
    audit.record({
      section: "orders",
      action: "delete",
      entityType: "client",
      entityId: clientId,
      summaryRu: `Персональные данные клиента удалены повторно после восстановления из бэкапа (LGPD)${open.length > 0 ? `. Закройте заказы: ${open.join(", ")}` : ""}`,
      diff: { after: { erased: true, erasedAt: erasedAt.toISOString(), openOrders: open, archived } },
    });
    if (record && target) await writeRecord(target, record);
    return open;
  });
}

/**
 * Erases again every client on the list whose erasure this database lost with a restore. Runs as the
 * owner of the tables (the restore's login), so the rules that ask the person first do not apply: the
 * client was erased already, and an order or a case that the backup shows open does not bring them
 * back. Safe to repeat. One client that fails, or an entry that is not certain, does not stop the
 * others: it is in `problems`, and so is a list that is missing or older than the backup.
 */
export async function repeatErasures(
  db: DbExecutor,
  store: OffsiteStore,
  storage: FileStorage | null,
  context: AuditContext,
  {
    copyArchive = null,
    env,
    signal,
  }: { copyArchive?: ArchiveCopier | null; env?: Env; signal?: AbortSignal } = {},
): Promise<RepeatedErasures> {
  const here = await thisPanel(db, env);
  const restores = await restoresOf(db);
  const list = await readErasureList(store, here, signal);
  const problems = [...list.unreadable.map(unreadable), ...list.unexpected.map(unexpected)];
  const result: RepeatedErasures = {
    listed: list.entries.length + list.unreadable.length,
    repeated: 0,
    openOrders: [],
    filesLeft: 0,
    problems,
  };
  problems.push(...(await listGaps(db, list, restores)));

  const buckets = await offsiteFileBuckets(store, signal);
  const practice = await isPracticeCopy(store, here, signal);
  for (const entry of list.entries) {
    const { clientId, folders } = entry;
    try {
      const state = await clientState(db, clientId);
      const erasedAt = lostErasure(entry, here, restores);
      if (!erasedAt) {
        if (state === "erased") continue;
        // An unknown client of another panel is no matter here, unless there are files of theirs.
        if (state === "live") problems.push(notCertain(clientId, await ordersOf(db, clientId)));
        else if (await anyFile(store, storage, buckets, folders, signal))
          problems.push(
            `There are files of client ${clientId}, who is on the list of erased clients and not in this database, and the entry is not from this panel or no restore explains it. They were not deleted`,
          );
        continue;
      }
      if (state === "live") {
        const archived = entry.archived && archiveUntil(erasedAt) > new Date();
        const places = { storage, store, buckets, env, signal };
        result.openOrders.push(...(await eraseAgain(db, context, clientId, erasedAt, archived, places)));
        result.repeated += 1;
      }
    } catch (error) {
      problems.push(`Client ${clientId} could not be erased again (${reasonOf(error)})`);
      continue;
    }
    // Also folders this database does not know (a visit planned after the backup was made), and again
    // on a second run, in case the first one could not remove them.
    try {
      const kept = (await keptArchives(db, [clientId])).has(clientId);
      const archive = kept ? archiveStore(storage, env) : null;
      if (storage) for (const folder of folders) await emptyFolder(storage, clientId, folder, archive);
      // With an archive, `eraseOffsiteCopies` below: not before the archive itself is offsite.
      if (!practice && !kept) await emptyOffsite(store, buckets, folders, signal);
    } catch (error) {
      result.filesLeft += 1;
      console.error(`[lgpd] files of erased client ${clientId} not removed yet:`, (error as Error).name);
    }
  }
  if (storage) result.filesLeft += (await eraseClientFiles(db, storage, context, { env })).failed;
  result.filesLeft += (await eraseOffsiteCopies(db, store, context, { copyArchive, env, signal })).failed;
  // The backup may be from before the day of an archive that was deleted since.
  result.filesLeft += (await destroyExpiredArchives(db, storage, store, context, { env, signal })).failed;
  return result;
}

/** The database's own words for a refusal (they name no person); else only the error's name. */
function reasonOf(error: unknown): string {
  const cause = (error as { cause?: { message?: unknown } }).cause?.message;
  return cause === "a client is erased by the owner only" ? cause : (error as Error).name;
}

/** Why the list may lack an erasure: nobody may take it for «nobody was erased». */
async function listGaps(db: DbExecutor, list: ErasureList, { heldUntil }: Restores): Promise<string[]> {
  const gaps: string[] = [];
  if (!list.checkedAt)
    gaps.push(
      "The list of erased clients is missing in the offsite bucket: who was erased after this backup is not known",
    );
  else if (heldUntil && heldUntil.getTime() - list.checkedAt.getTime() > LIST_BEHIND_MS)
    gaps.push(
      `The list of erased clients is older than this backup: it was last compared on ${list.checkedAt.toISOString()}, the backup goes on to ${heldUntil.toISOString()}`,
    );
  const listed = new Set([...list.entries.map((e) => e.clientId), ...list.unreadable]);
  for (const clientId of await saidToBeListed(db))
    if (!listed.has(clientId))
      gaps.push(`The erasure of client ${clientId} was on the list of erased clients and is not there now`);
  return gaps;
}

/** Clients whose erasure this database marked as put on the list. */
export async function saidToBeListed(db: DbExecutor): Promise<string[]> {
  const rows = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ clientId: schema.clientErasures.clientId })
      .from(schema.clientErasures)
      .where(isNotNull(schema.clientErasures.offsiteErasedAt))
      .orderBy(asc(schema.clientErasures.erasedAt)),
  );
  return rows.map((row) => row.clientId);
}

async function anyFile(
  store: OffsiteStore,
  storage: FileStorage | null,
  buckets: readonly string[],
  folders: readonly string[],
  signal?: AbortSignal,
): Promise<boolean> {
  for (const folder of folders) {
    if (((await storage?.list(folder)) ?? []).length > 0) return true;
    for (const bucket of buckets)
      if ((await store.list(`${OFFSITE_FILES}/${bucket}/${folder}`, signal)).size > 0) return true;
  }
  return false;
}

/** Numbers of all the client's orders, so that a person can see who it is. */
async function ordersOf(db: DbExecutor, clientId: string): Promise<string[]> {
  const orders = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ number: schema.orders.number })
      .from(schema.orders)
      .where(eq(schema.orders.clientId, clientId))
      .orderBy(asc(schema.orders.number)),
  );
  return orders.map((o) => orderNumber(o.number));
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

export interface CheckedList {
  /** Erasures this database knows that the list lacked, put there now. */
  putBack: number;
  /** Clients whose erasure a restore undid: its last step did not run or did not finish. */
  back: string[];
  /** Clients on the list who are live here for no reason this database knows. */
  notCertain: string[];
  /** Entries and objects that cannot be read. */
  problems: string[];
}

/** The hourly look at the list: completes it from this database, then compares the clients with it. */
export async function checkErasureList(
  db: DbExecutor,
  store: OffsiteStore,
  { env, signal }: { env?: Env; signal?: AbortSignal } = {},
): Promise<CheckedList> {
  const here = await thisPanel(db, env);
  const putBack = await keepErasureList(db, store, here, { signal });
  const list = await readErasureList(store, here, signal);
  const restores = await restoresOf(db);
  const checked: CheckedList = {
    putBack,
    back: [],
    notCertain: [],
    problems: [...list.unreadable.map(unreadable), ...list.unexpected.map(unexpected)],
  };
  for (const entry of list.entries) {
    if ((await clientState(db, entry.clientId)) !== "live") continue;
    (lostErasure(entry, here, restores) ? checked.back : checked.notCertain).push(entry.clientId);
  }
  return checked;
}

/**
 * The storage folders a restore of the files leaves out: of the clients erased in this database, and
 * of those on this panel's list who are not in it (they came after the backup). Never of a live one.
 * With a closed archive, photos of the visits that are still offsite are not all in it: they come back,
 * and `eraseClientFiles` moves them there.
 */
export async function foldersToLeaveOut(
  db: DbExecutor,
  store: OffsiteStore,
  { env, signal }: { env?: Env; signal?: AbortSignal } = {},
): Promise<{ folders: Set<string>; problems: string[] }> {
  const here = await thisPanel(db, env);
  const erased = await erasedFolders(db);
  const list = await readErasureList(store, here, signal);
  for (const entry of list.entries) {
    const erasedAt = erasedHere(entry, here);
    if (!erasedAt || (await clientState(db, entry.clientId)) === "live") continue;
    const archive = entry.archived ? archiveUntil(erasedAt) : null;
    foldersOfErasure(erased, { ...entry, archive, offsiteDone: false });
  }
  return { folders: erased.leaveOut, problems: list.unreadable.map(unreadable) };
}
