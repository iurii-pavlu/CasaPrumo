/**
 * Backups (B-36a, docs/BACKEND.md §9, docs/adr/0009-backups-local.md): WAL-G base backups and
 * continuous WAL archiving on this machine, `backup_runs`, Telegram alerts. Encryption, the
 * offsite copy, retention and `backup_verify` come with B-36b; the restore rehearsal with B-37.
 */
export { alertText, notifyOwner, type AlertResult, type BackupAlert } from "./alerts";
export { BackupConfigError, localDay, OFFSITE_VARS, readOffsiteState, type OffsiteState } from "./config";
export { DockerComposeDriver, failureReason, type DockerComposeDriverOptions } from "./docker-driver";
export {
  checkBackupOverdue,
  checkWalArchiving,
  runBaseBackup,
  type BaseBackupOptions,
  type BaseBackupResult,
  type ClientProvider,
  type OverdueCheckOptions,
  type WalCheckOptions,
  type WalCheckResult,
} from "./service";
export { ARCHIVE_TIMEOUT_MS, evaluateWal, readArchiverStatus, WAL_LAG_LIMIT_MS, type WalHealth } from "./wal";
export { BASE_BACKUP_FOLDER, BASE_BACKUP_NAME, manifestChecksum, parseBackupList, WAL_FOLDER } from "./walg";
export type * from "./types";
