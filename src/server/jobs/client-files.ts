import { systemContext } from "@/server/audit";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { fileStorage, type FileStorage } from "@/server/files/storage";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `client_files_erase` (C-30, LGPD): every hour removes the files of erased clients that
 * the owner's action could not remove at once (src/server/clients/erase-files.ts). Usually there is
 * nothing to do. Files that stay fail the run, so the worker tells the owner after its retries.
 */
export function clientFilesEraseJob(storage: () => FileStorage | null = () => fileStorage()): JobDefinition {
  return {
    name: "client_files_erase",
    description: "Removes the files of clients erased at their request that are still in the storage",
    schedule: "35 * * * *",
    async run({ db }) {
      const target = storage();
      // Without a storage there are no files to remove either.
      if (!target) return;
      const result = await eraseClientFiles(db, target, systemContext("job"));
      if (result.done > 0 || result.failed > 0)
        console.log(JSON.stringify({ level: "info", msg: "files of erased clients", ...result }));
      if (result.failed > 0)
        throw new Error(`Files of ${result.failed} erased client(s) are still in the storage`);
    },
  };
}

export const clientFilesErase = clientFilesEraseJob();
