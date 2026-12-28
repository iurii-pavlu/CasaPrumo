import { systemContext } from "@/server/audit";
import type { OffsiteStore } from "@/server/backups";
import { closeErasedCharges } from "@/server/clients/erase-charges";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { clientsBackAfterRestore } from "@/server/clients/erase-offsite";
import { fileStorage, type FileStorage } from "@/server/files/storage";
import { appPixProvider } from "@/server/payments/app-provider";
import type { PixProvider } from "@/server/payments/types";
import { offsiteStoreFromEnv } from "./client-erasures-offsite";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `client_files_erase` (C-30, LGPD): every hour removes the files of erased clients that
 * the owner's action could not remove at once (src/server/clients/erase-files.ts), withdraws their
 * Pix QR codes that are still payable (erase-charges.ts), and checks that no client on the list of
 * erasures came back with a restored backup (erase-offsite.ts). Usually there is nothing to do.
 * Files that stay, or a client who is back, fail the run, so the worker tells the owner after its
 * retries. A QR code the bank does not confirm does not: it expires, and a payment is not lost.
 */
export function clientFilesEraseJob(
  storage: () => FileStorage | null = () => fileStorage(),
  offsite: () => OffsiteStore | null = offsiteStoreFromEnv,
  provider: () => PixProvider = appPixProvider,
): JobDefinition {
  return {
    name: "client_files_erase",
    description:
      "Removes the files and Pix QR codes left of clients erased at their request, and checks that none came back",
    schedule: "35 * * * *",
    async run({ db, signal }) {
      const context = systemContext("job");
      const target = storage();
      // Without a storage there are no files to remove either.
      const files = target ? await eraseClientFiles(db, target, context) : { done: 0, files: 0, failed: 0 };
      const charges = await closeErasedCharges(db, provider, context);
      if (files.done > 0 || files.failed > 0 || charges.closed > 0 || charges.left > 0)
        console.log(JSON.stringify({ level: "info", msg: "erased clients", ...files, charges }));
      const store = offsite();
      const back = store ? await clientsBackAfterRestore(db, store, signal) : 0;
      const problems = [
        files.failed > 0 ? `Files of ${files.failed} erased client(s) are still in the storage` : null,
        back > 0
          ? `${back} erased client(s) are back after a restore: run \`npm run backup -- repeat-erasures\` (server: sh deploy/backup.sh repeat-erasures)`
          : null,
      ].filter((p) => p !== null);
      if (problems.length > 0) throw new Error(problems.join("; "));
    },
  };
}

export const clientFilesErase = clientFilesEraseJob();
