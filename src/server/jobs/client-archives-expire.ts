import { systemContext } from "@/server/audit";
import type { OffsiteStore } from "@/server/backups";
import { destroyExpiredArchives } from "@/server/clients/archive-expire";
import { fileStorage, type FileStorage } from "@/server/files/storage";
import { offsiteStoreFromEnv } from "./client-erasures-offsite";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `client_archives_expire` (C-30c, LGPD): every night deletes the closed archives of erased
 * clients whose five years are over, their offsite copies included
 * (src/server/clients/archive-expire.ts). One that stays fails the run, so the worker tells the owner.
 */
export function clientArchivesExpireJob(
  storage: () => FileStorage | null = () => fileStorage(),
  offsite: () => OffsiteStore | null = offsiteStoreFromEnv,
  env: Record<string, string | undefined> = process.env,
): JobDefinition {
  return {
    name: "client_archives_expire",
    description:
      "At 02:50 deletes the closed archives of erased clients whose five years are over, offsite copies included",
    schedule: "50 2 * * *",
    async run({ db, signal }) {
      const result = await destroyExpiredArchives(db, storage(), offsite(), systemContext("job"), {
        env,
        signal,
      });
      if (result.done > 0 || result.failed > 0)
        console.log(JSON.stringify({ level: "info", msg: "archives of erased clients", ...result }));
      if (result.failed > 0)
        throw new Error(`${result.failed} archive(s) past their day are not deleted yet`);
    },
  };
}

export const clientArchivesExpire = clientArchivesExpireJob();
