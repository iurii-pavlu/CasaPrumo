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
 * Safe to repeat and to run twice at once. The copies at the offsite backup are
 * not touched here (docs/LGPD.md, «Backups»).
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { systemScope, setRowScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import type { FileStorage } from "@/server/files/storage";

/** The only folders an erasure may empty. */
const FOLDER = /^(jobs|quotes)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/$/;

export interface ErasedFiles {
  /** Erasures whose files are gone now. */
  done: number;
  /** Files removed by this run. */
  files: number;
  /** Erasures still waiting: the next run takes them again. */
  failed: number;
}

/** Empties the folders of every erased client that still waits, or of `clientId` only. */
export async function eraseClientFiles(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  clientId?: string,
  now: () => Date = () => new Date(),
): Promise<ErasedFiles> {
  const waiting = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        id: schema.clientErasures.id,
        clientId: schema.clientErasures.clientId,
        prefixes: schema.clientErasures.filePrefixes,
      })
      .from(schema.clientErasures)
      .where(
        and(
          isNull(schema.clientErasures.filesErasedAt),
          clientId === undefined ? undefined : eq(schema.clientErasures.clientId, clientId),
        ),
      )
      .orderBy(asc(schema.clientErasures.erasedAt)),
  );
  const result: ErasedFiles = { done: 0, files: 0, failed: 0 };
  for (const erasure of waiting) {
    try {
      let files = 0;
      for (const prefix of erasure.prefixes) {
        if (!FOLDER.test(prefix)) throw new Error("Not a folder of a job or a quote");
        for (const key of await storage.list(prefix)) {
          await storage.delete(key);
          files += 1;
        }
      }
      result.files += files;
      await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        const marked = await tx
          .update(schema.clientErasures)
          .set({ filesErasedAt: now(), filesErased: files })
          .where(and(eq(schema.clientErasures.id, erasure.id), isNull(schema.clientErasures.filesErasedAt)))
          .returning({ id: schema.clientErasures.id });
        // Another run was faster: it wrote the entry.
        if (marked.length === 0) return;
        audit.record({
          section: "orders",
          action: "delete",
          entityType: "client",
          entityId: erasure.clientId,
          summaryRu: `Файлы удалённого клиента (LGPD) убраны из хранилища: ${files}`,
          diff: { after: { filesErased: files } },
        });
      });
      result.done += 1;
    } catch (error) {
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
