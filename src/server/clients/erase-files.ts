/**
 * The files of erased clients (LGPD, C-30): photos of the visits, photos and
 * drawings of the measurements, quote PDFs. They are in the file storage, which
 * takes no part in the erasure's transaction, so the database wrote down their
 * folders (`client_erasures.file_prefixes`) and this empties them after the
 * commit: at once when the owner erases, and every hour by the job
 * `client_files_erase` for whatever was left (the storage was down, the server
 * stopped). A whole folder is emptied, not the files listed in the database: a
 * photo whose upload failed half-way is in the storage only.
 *
 * The folders of the visits go into the client's closed archive for five years
 * when there is one (C-30c, `archive.ts`): each file is deleted only once its
 * sealed copy is there. Everything else is deleted.
 *
 * Safe to repeat and to run twice at once. The copies at the offsite backup are
 * `erase-offsite.ts`'s.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { systemScope, setRowScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { ERASED_FOLDER } from "@/server/backups/erasure-list";
import type { FileStorage } from "@/server/files/storage";
import { keptArchives } from "./archive";
import { archivedPhotos, archiveFile, archiveStore, type ArchiveStore } from "./archive-store";

export interface ErasedFiles {
  /** Erasures whose files are gone now. */
  done: number;
  /** Files removed by this run. */
  files: number;
  /** Files moved into the closed archive by this run. */
  archived: number;
  /** Erasures still waiting: the next run takes them again. */
  failed: number;
}

/** Rolls a run's transaction back when another run has written the same entry already: not a failure. */
export class DoneByAnotherRun extends Error {}

/** Empties one folder of an erased client: a visit's goes to `archive` when there is one. */
export async function emptyFolder(
  storage: FileStorage,
  clientId: string,
  folder: string,
  archive: ArchiveStore | null,
): Promise<{ files: number; archived: number }> {
  if (!ERASED_FOLDER.test(folder)) throw new Error("Not a folder of a job or a quote");
  const keeps = archive !== null && folder.startsWith("jobs/");
  const keys = await storage.list(folder);
  for (const key of keys)
    if (keeps) await archiveFile(archive, clientId, key);
    else await storage.delete(key);
  return keeps ? { files: 0, archived: keys.length } : { files: keys.length, archived: 0 };
}

export interface EraseFilesOptions {
  /** Only this client's; by default every erasure that waits. */
  clientId?: string;
  /** Also erasures that are done already: files that a restore of the storage brought back. */
  again?: boolean;
  now?: () => Date;
  env?: Record<string, string | undefined>;
}

/** Empties the folders of every erased client that still waits, or of one client only. */
export async function eraseClientFiles(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  { clientId, again = false, now = () => new Date(), env }: EraseFilesOptions = {},
): Promise<ErasedFiles> {
  const waiting = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        id: schema.clientErasures.id,
        clientId: schema.clientErasures.clientId,
        prefixes: schema.clientErasures.filePrefixes,
        doneAt: schema.clientErasures.filesErasedAt,
        photos: schema.clientArchives.photos,
      })
      .from(schema.clientErasures)
      .leftJoin(schema.clientArchives, eq(schema.clientArchives.clientId, schema.clientErasures.clientId))
      .where(
        and(
          again ? undefined : isNull(schema.clientErasures.filesErasedAt),
          clientId === undefined ? undefined : eq(schema.clientErasures.clientId, clientId),
        ),
      )
      .orderBy(asc(schema.clientErasures.erasedAt)),
  );
  const result: ErasedFiles = { done: 0, files: 0, archived: 0, failed: 0 };
  const kept = await keptArchives(
    db,
    waiting.map((e) => e.clientId),
  );
  for (const erasure of waiting) {
    try {
      const archive = kept.has(erasure.clientId) ? archiveStore(storage, env) : null;
      let files = 0;
      let archived = 0;
      for (const prefix of erasure.prefixes) {
        const emptied = await emptyFolder(storage, erasure.clientId, prefix, archive);
        files += emptied.files;
        archived += emptied.archived;
      }
      result.files += files;
      result.archived += archived;
      const photos = archive ? (await archivedPhotos(storage, erasure.clientId)).length : null;
      // Done long ago and nothing came back: there is nothing to write down.
      if (erasure.doneAt && files + archived === 0 && (photos === null || photos === erasure.photos)) {
        result.done += 1;
        continue;
      }
      await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        if (photos !== null)
          await tx
            .update(schema.clientArchives)
            .set({ photos })
            .where(eq(schema.clientArchives.clientId, erasure.clientId));
        const marked = await tx
          .update(schema.clientErasures)
          .set({ filesErasedAt: now(), filesErased: files })
          .where(and(eq(schema.clientErasures.id, erasure.id), isNull(schema.clientErasures.filesErasedAt)))
          .returning({ id: schema.clientErasures.id });
        if (marked.length === 0 && erasure.doneAt === null) throw new DoneByAnotherRun();
        audit.record({
          section: "orders",
          action: "delete",
          entityType: "client",
          entityId: erasure.clientId,
          summaryRu:
            photos === null
              ? `Файлы удалённого клиента (LGPD) убраны из хранилища: ${files}`
              : `Файлы удалённого клиента (LGPD): в закрытый архив ${archived}, стёрто ${files}`,
          diff: { after: { filesErased: files, archived } },
        });
      });
      result.done += 1;
    } catch (error) {
      if (error instanceof DoneByAnotherRun) continue;
      result.failed += 1;
      // The id only: no key, name or message of the storage.
      console.error(
        `[lgpd] files of erased client ${erasure.clientId} not removed yet:`,
        (error as Error).name,
      );
    }
  }
  return result;
}
