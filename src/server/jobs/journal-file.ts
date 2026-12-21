import { systemContext, type DbExecutor } from "@/server/audit";
import { writeMissingJournalFiles } from "@/server/audit/daily-file";
import { fileStorage, type FileStorage } from "@/server/files/storage";
import { queueNotification } from "@/server/notifications/outbox";
import type { JobDefinition } from "./types";

/** What the job does when a stored day's file differs from the journal (tests pass their own). */
export type JournalFileAlert = (day: string, db: DbExecutor) => Promise<void> | void;

/**
 * An urgent Telegram message to every active owner, on the journal-integrity event that cannot be
 * switched off or delayed (`auditChainBroken`, as the chain check): the day's file in the storage
 * no longer matches the journal, so entries may have been changed or removed outside the panel,
 * unless the database was just restored from a backup. Sent once per day: the day is then done.
 */
export const alertJournalFileDiffers: JournalFileAlert = async (day, db) => {
  const dayText = `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
  try {
    await queueNotification(db, {
      event: "auditChainBroken",
      entityType: "journal_file",
      entityId: day,
      texts: {
        ru: `Casa Prumo: СРОЧНО. Файл журнала действий за ${dayText} в хранилище не совпадает с журналом в базе. Записи могли изменить или удалить в обход панели. Если вы только что восстанавливали базу из копии, это ожидаемо. Иначе ничего не удаляйте и проверьте журнал и бэкапы.`,
        "pt-BR": `Casa Prumo: URGENTE. O arquivo do registro de atividades de ${dayText} no armazenamento não confere com o registro no banco. Registros podem ter sido alterados ou apagados fora do painel. Se você acabou de restaurar o banco de um backup, isso é esperado. Caso contrário, não apague nada e confira o registro e os backups.`,
      },
    });
  } catch (error) {
    console.error("[notify] journal-file alert not queued:", (error as Error).name);
  }
};

/**
 * BACKEND §5 `audit_daily_export` (B-39a): at 00:10 São Paulo time, yesterday's journal file, and
 * any day the worker missed within the look-back window (src/server/audit/daily-file.ts); a stored
 * file that differs from the journal alerts the owner. Without the file storage it writes nothing
 * and says so in the log every night.
 */
export function auditDailyExportJob(
  storage: () => FileStorage | null = () => fileStorage(),
  onDiffers: JournalFileAlert = alertJournalFileDiffers,
): JobDefinition {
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
      for (const outcome of outcomes) {
        console.log(JSON.stringify({ level: "info", msg: "daily journal file", ...outcome }));
        if (outcome.status === "differs") await onDiffers(outcome.day, db);
      }
    },
  };
}

export const auditDailyExport = auditDailyExportJob();
