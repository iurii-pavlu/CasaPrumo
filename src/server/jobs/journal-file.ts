import { systemContext } from "@/server/audit";
import { writeMissingJournalFiles } from "@/server/audit/daily-file";
import { fileStorage, type FileStorage } from "@/server/files/storage";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `audit_daily_export` (B-39a): at 00:10 São Paulo time, yesterday's journal file, and
 * any day the worker missed within the look-back window (src/server/audit/daily-file.ts). Without
 * the file storage it writes nothing and says so in the log every night.
 */
export function auditDailyExportJob(storage: () => FileStorage | null = () => fileStorage()): JobDefinition {
  return {
    name: "audit_daily_export",
    description: "At 00:10 writes yesterday's activity journal to the file storage as a .jsonl.gz and a .csv",
    schedule: "10 0 * * *",
    timeoutSeconds: 1800,
    async run({ db }) {
      const target = storage();
      if (!target) {
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "daily journal file not written: the file storage is not set up (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)",
          }),
        );
        return;
      }
      const outcomes = await writeMissingJournalFiles(db, target, systemContext("job"));
      for (const outcome of outcomes)
        console.log(JSON.stringify({ level: "info", msg: "daily journal file", ...outcome }));
    },
  };
}

export const auditDailyExport = auditDailyExportJob();
