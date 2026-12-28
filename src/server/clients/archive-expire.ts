/** The end of a closed archive (LGPD, C-30c; `archive.ts`): five years after the erasure nothing is left. */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import {
  archiveFolder,
  archiveUntil,
  erasedHere,
  isPracticeCopy,
  offsiteFileBuckets,
  OFFSITE_FILES,
  readErasureList,
  thisPanel,
  type OffsiteStore,
} from "@/server/backups";
import type { FileStorage } from "@/server/files/storage";
import { DoneByAnotherRun } from "./erase-files";

export interface ExpiredArchives {
  /** Archives with nothing left anywhere. */
  done: number;
  files: number;
  /** Encrypted copies deleted offsite. */
  copies: number;
  /** Still waiting: the next run takes them again. */
  failed: number;
}

/**
 * Deletes every archive whose five years are over: the file storage first, so that no copy of it
 * is made any more, then the offsite copies, then the database notes it. Also one that only the list of
 * erased clients knows (its client came after the backup this database was restored from). Safe to
 * repeat. A copy of the server's database on a PC deletes only its own.
 */
export async function destroyExpiredArchives(
  db: DbExecutor,
  storage: FileStorage | null,
  offsite: OffsiteStore | null,
  context: AuditContext,
  { env, signal }: { env?: Record<string, string | undefined>; signal?: AbortSignal } = {},
): Promise<ExpiredArchives> {
  const { clientArchives } = schema;
  const known = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        clientId: clientArchives.clientId,
        due: sql<boolean>`${clientArchives.destroyedAt} is null and ${clientArchives.keepUntil} <= now()`,
      })
      .from(clientArchives)
      .orderBy(asc(clientArchives.keepUntil)),
  );
  const due = known.filter((a) => a.due).map((a) => a.clientId);
  const listOnly = new Set<string>();
  let store: OffsiteStore | null = null;
  if (offsite) {
    const here = await thisPanel(db, env);
    if (!(await isPracticeCopy(offsite, here, signal))) store = offsite;
    const ids = new Set(known.map((a) => a.clientId));
    for (const entry of (await readErasureList(offsite, here, signal)).entries) {
      const erasedAt = entry.archived && !ids.has(entry.clientId) ? erasedHere(entry, here) : null;
      if (erasedAt && archiveUntil(erasedAt) <= new Date()) listOnly.add(entry.clientId);
    }
    due.push(...listOnly);
  }
  const result: ExpiredArchives = { done: 0, files: 0, copies: 0, failed: 0 };
  if (due.length === 0) return result;
  const buckets = store ? await offsiteFileBuckets(store, signal) : [];
  for (const clientId of due) {
    try {
      const folder = archiveFolder(clientId);
      const files = (await storage?.list(folder)) ?? [];
      for (const key of files) await storage?.delete(key);
      let copies = 0;
      if (store)
        for (const bucket of buckets) {
          const keys = [...(await store.list(`${OFFSITE_FILES}/${bucket}/${folder}`, signal)).keys()];
          await store.delete(keys, signal);
          copies += keys.length;
        }
      // An entry stays on the list for ever: once its archive is gone there is nothing to write down.
      if (listOnly.has(clientId) && files.length + copies === 0) continue;
      await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        const marked = await tx
          .update(clientArchives)
          .set({ destroyedAt: sql`now()` })
          .where(and(eq(clientArchives.clientId, clientId), isNull(clientArchives.destroyedAt)))
          .returning({ clientId: clientArchives.clientId });
        if (marked.length === 0 && files.length + copies === 0) throw new DoneByAnotherRun();
        audit.record({
          section: "orders",
          action: "delete",
          entityType: "client_archive",
          entityId: clientId,
          summaryRu: `Архив удалённого клиента (LGPD) стёрт: прошло 5 лет. Файлов: ${files.length}, внешних копий: ${copies}`,
          diff: { after: { files: files.length, copies } },
        });
      });
      result.done += 1;
      result.files += files.length;
      result.copies += copies;
    } catch (error) {
      if (error instanceof DoneByAnotherRun) continue;
      result.failed += 1;
      console.error(`[lgpd] archive of client ${clientId} not deleted yet:`, (error as Error).name);
    }
  }
  return result;
}
