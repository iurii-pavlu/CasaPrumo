import { systemContext } from "@/server/audit";
import {
  archiveCopier,
  localBackupDriver,
  readOffsiteSettings,
  S3OffsiteStore,
  type ArchiveCopier,
  type OffsiteStore,
} from "@/server/backups";
import { eraseOffsiteCopies } from "@/server/clients/erase-offsite";
import type { JobDefinition } from "./types";

/** The offsite bucket of the BACKUP_* variables, or null while the offsite copy is off. */
export function offsiteStoreFromEnv(): OffsiteStore | null {
  const settings = readOffsiteSettings();
  return settings ? new S3OffsiteStore(settings) : null;
}

/**
 * BACKEND §5 `client_erasures_offsite` (C-30b, LGPD): every 5 minutes, like the copy of the WAL,
 * puts newly erased clients on the list in the offsite bucket, copies their closed archive there
 * and deletes the offsite copies of their files (src/server/clients/erase-offsite.ts). Usually one look
 * at the database and nothing else. While the offsite copy is off the erasures wait.
 */
export function clientErasuresOffsiteJob(
  store: () => OffsiteStore | null = offsiteStoreFromEnv,
  copier: () => ArchiveCopier | null = () => archiveCopier({ driver: localBackupDriver() }),
): JobDefinition {
  return {
    name: "client_erasures_offsite",
    description:
      "Every 5 minutes notes newly erased clients outside the database and deletes the offsite copies of their files",
    schedule: "*/5 * * * *",
    // The next run comes in 5 minutes.
    retryLimit: 0,
    async run({ db, signal }) {
      const target = store();
      if (!target) return;
      const result = await eraseOffsiteCopies(db, target, systemContext("job"), {
        copyArchive: copier(),
        signal,
      });
      if (result.done > 0 || result.failed > 0)
        console.log(JSON.stringify({ level: "info", msg: "erased clients offsite", ...result }));
      if (result.failed > 0) throw new Error(`${result.failed} erased client(s) not done offsite yet`);
    },
  };
}

export const clientErasuresOffsite = clientErasuresOffsiteJob();
