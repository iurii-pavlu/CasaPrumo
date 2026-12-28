/**
 * Telegram alerts to the owner about backups (B-36a, docs/BACKEND.md §9 and §16.3). Since
 * B-32b they are queued as the `backupFailed` event (`notification_outbox`) and the
 * `notification_dispatch` job sends them by its rule: urgent by default, so they ignore quiet
 * hours; the owner may switch the event off in Settings. Every alert is also written to the
 * worker's log, so it is never lost when the event is off or nobody has linked Telegram yet.
 */
import { JOBS_TIME_ZONE } from "@/server/jobs/types";
import { queueNotification } from "@/server/notifications/outbox";
import type { BotLocale } from "@/server/telegram";
import type { BackupDb } from "./types";

export type BackupAlert =
  /** The nightly base backup failed on its last attempt. */
  | { kind: "backup_failed"; error: string; attempts: number; lastOkAt: Date | null }
  /** 04:00 and no successful base backup today. */
  | { kind: "backup_overdue"; running: boolean; lastOkAt: Date | null }
  /** WAL files are not being archived: the ~5 minute promise is broken. */
  | { kind: "wal_failing"; detail: string }
  /** Archiving works again after `wal_failing`. */
  | { kind: "wal_recovered" }
  /** The encrypted offsite copy failed (B-36b): backups are only on this machine. */
  | { kind: "offsite_failing"; detail: string }
  /** Some files are offsite with other content and are not overwritten; the rest is copied. */
  | { kind: "offsite_clash"; detail: string }
  /** The offsite copy works again after `offsite_failing` or `offsite_clash`. */
  | { kind: "offsite_recovered" }
  /**
   * The daily check of the newest base backup (B-36b `backup_verify`) found a problem, or could
   * not run (`failed` empty). `failed` names the checks: fresh, checksum, size, offsite.
   */
  | {
      kind: "verify_failed";
      backup: string | null;
      failed: ("fresh" | "checksum" | "size" | "offsite")[];
      detail: string;
    }
  /** Old backups could not be deleted (B-36b retention): the disk or the bucket keeps filling. */
  | { kind: "retention_failed"; detail: string }
  /**
   * The nightly encrypted copy of the file storage (photos, PDFs) failed (B-36b part 3): files
   * added since the last good copy exist only on this server.
   */
  | { kind: "files_failed"; detail: string; lastOkAt: Date | null }
  /**
   * The monthly restore test (B-37a) could not restore the newest base backup into a working
   * database, or the copy does not match the live one: the backups may not be usable.
   */
  | { kind: "restore_test_failed"; backup: string | null; detail: string };

export interface AlertResult {
  /** Messages queued, one per active owner. */
  queued: number;
  /** The owner switched the `backupFailed` event off: nothing queued (the log still has it). */
  disabled: boolean;
}

/** Longest error detail put into a message. */
const MAX_DETAIL = 300;
const cut = (text: string) => (text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text);

function when(at: Date | null, locale: BotLocale): string {
  if (!at) return locale === "ru" ? "ещё не было" : "ainda nenhum";
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "pt-BR", {
    timeZone: JOBS_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}

const VERIFY_LABELS = {
  fresh: ["последний бэкап старше 26 часов", "o último backup tem mais de 26 horas"],
  checksum: ["файлы бэкапа изменились", "os arquivos do backup mudaram"],
  size: ["подозрительный размер", "tamanho suspeito"],
  offsite: ["неполная копия во внешнем хранилище", "cópia externa incompleta"],
} as const;

/** The message text in the owner's language. Plain text (B-30: no parse mode). */
export function alertText(alert: BackupAlert, locale: BotLocale): string {
  const ru = locale === "ru";
  switch (alert.kind) {
    case "backup_failed":
      return ru
        ? `Casa Prumo: ночной бэкап базы не удался (попыток: ${alert.attempts}). Причина: ${cut(alert.error)}\nПоследний удачный бэкап: ${when(alert.lastOkAt, locale)}. Проверьте, что база данных и Docker работают, и запустите бэкап вручную.`
        : `Casa Prumo: o backup noturno do banco falhou (tentativas: ${alert.attempts}). Motivo: ${cut(alert.error)}\nÚltimo backup bem-sucedido: ${when(alert.lastOkAt, locale)}. Verifique se o banco de dados e o Docker estão funcionando e rode o backup manualmente.`;
    case "backup_overdue":
      return ru
        ? `Casa Prumo: к 04:00 нет удачного бэкапа базы за сегодня${alert.running ? " (бэкап ещё идёт)" : ""}. Последний удачный: ${when(alert.lastOkAt, locale)}.`
        : `Casa Prumo: às 04:00 não há backup do banco de hoje${alert.running ? " (o backup ainda está em andamento)" : ""}. Último bem-sucedido: ${when(alert.lastOkAt, locale)}.`;
    case "wal_failing":
      return ru
        ? `Casa Prumo: журнал изменений базы (WAL) не копируется в бэкап, можно потерять больше 5 минут данных. ${cut(alert.detail)}`
        : `Casa Prumo: o registro de alterações do banco (WAL) não está sendo copiado para o backup; podem se perder mais de 5 minutos de dados. ${cut(alert.detail)}`;
    case "wal_recovered":
      return ru
        ? "Casa Prumo: копирование журнала изменений базы (WAL) в бэкап снова работает."
        : "Casa Prumo: a cópia do registro de alterações do banco (WAL) para o backup voltou a funcionar.";
    case "offsite_failing":
      return ru
        ? `Casa Prumo: бэкапы не копируются во внешнее хранилище, они есть только на этом сервере. Причина: ${cut(alert.detail)}\nПроверьте ключи BACKUP_S3_* в .env и доступ к хранилищу.`
        : `Casa Prumo: os backups não estão sendo copiados para o armazenamento externo; existem só neste servidor. Motivo: ${cut(alert.detail)}\nVerifique as chaves BACKUP_S3_* no .env e o acesso ao armazenamento.`;
    case "offsite_clash":
      return ru
        ? `Casa Prumo: часть файлов бэкапа не скопирована во внешнее хранилище: там уже есть файлы с такими именами, но с другим содержимым. Они не перезаписаны, всё остальное копируется. ${cut(alert.detail)}\nЧто делать: инструкция по восстановлению, «already holds».`
        : `Casa Prumo: parte dos arquivos do backup não foi copiada para o armazenamento externo: já existem lá arquivos com os mesmos nomes e outro conteúdo. Eles não foram sobrescritos; todo o resto é copiado. ${cut(alert.detail)}\nO que fazer: guia de restauração, «already holds».`;
    case "offsite_recovered":
      return ru
        ? "Casa Prumo: копирование бэкапов во внешнее хранилище снова работает."
        : "Casa Prumo: a cópia dos backups para o armazenamento externo voltou a funcionar.";
    case "verify_failed": {
      const labels = alert.failed.map((check) => VERIFY_LABELS[check][ru ? 0 : 1]).join(", ");
      const name = alert.backup ?? (ru ? "(нет бэкапа)" : "(nenhum backup)");
      if (alert.failed.length === 0)
        return ru
          ? `Casa Prumo: ежедневная проверка бэкапа ${name} не выполнилась. Причина: ${cut(alert.detail)}`
          : `Casa Prumo: a verificação diária do backup ${name} não rodou. Motivo: ${cut(alert.detail)}`;
      return ru
        ? `Casa Prumo: бэкап ${name} не прошёл ежедневную проверку: ${labels}. Подробности: ${cut(alert.detail)}`
        : `Casa Prumo: o backup ${name} não passou na verificação diária: ${labels}. Detalhes: ${cut(alert.detail)}`;
    }
    case "retention_failed":
      return ru
        ? `Casa Prumo: не удалось удалить старые бэкапы. Причина: ${cut(alert.detail)}\nНовые бэкапы продолжают делаться, но место на диске или в хранилище будет заканчиваться.`
        : `Casa Prumo: não foi possível apagar os backups antigos. Motivo: ${cut(alert.detail)}\nOs novos backups continuam, mas o espaço no disco ou no armazenamento vai acabar.`;
    case "files_failed":
      return ru
        ? `Casa Prumo: копия файлов (фото, PDF) во внешнее хранилище не удалась. Причина: ${cut(alert.detail)}\nФайлы, добавленные после последней удачной копии (${when(alert.lastOkAt, locale)}), есть только на сервере. Повтор будет следующей ночью.`
        : `Casa Prumo: a cópia dos arquivos (fotos, PDF) para o armazenamento externo falhou. Motivo: ${cut(alert.detail)}\nOs arquivos adicionados desde a última cópia boa (${when(alert.lastOkAt, locale)}) estão só no servidor. Nova tentativa na próxima noite.`;
    case "restore_test_failed": {
      const name = alert.backup ?? (ru ? "(нет бэкапа)" : "(nenhum backup)");
      return ru
        ? `Casa Prumo: ежемесячная проверка восстановления не пройдена: бэкап ${name} не восстановился в рабочую базу или не совпал с ней. Причина: ${cut(alert.detail)}\nБэкапы могут быть непригодны, проверьте их до следующей ночи.`
        : `Casa Prumo: o teste mensal de restauração falhou: o backup ${name} não foi restaurado como um banco funcionando ou não confere com ele. Motivo: ${cut(alert.detail)}\nOs backups podem estar inutilizáveis; verifique antes da próxima noite.`;
    }
  }
}

/**
 * Queues `alert` for every active owner (event `backupFailed`). Never throws: a backup alert
 * must not turn into a second failure. Each alert is its own entity (kind and time), so the
 * 10-minute dedupe never drops a state change that the backup jobs report.
 */
export async function notifyOwner(
  db: BackupDb,
  alert: BackupAlert,
  now: Date = new Date(),
): Promise<AlertResult> {
  console.error(
    JSON.stringify({ level: "error", msg: "backup alert", alert: alert.kind, text: alertText(alert, "ru") }),
  );
  try {
    const result = await queueNotification(
      db,
      {
        event: "backupFailed",
        entityType: "backup",
        entityId: `${alert.kind}:${now.toISOString()}`,
        texts: { ru: alertText(alert, "ru"), "pt-BR": alertText(alert, "pt-BR") },
      },
      now,
    );
    if (result.disabled)
      console.error(
        JSON.stringify({ level: "error", msg: "backup alert: the owner switched the event off in Settings" }),
      );
    return { queued: result.queued, disabled: result.disabled };
  } catch (error) {
    console.error(
      JSON.stringify({ level: "error", msg: "backup alert not queued", error: (error as Error).message }),
    );
    return { queued: 0, disabled: false };
  }
}
