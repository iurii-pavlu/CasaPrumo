/**
 * Backups (docs/BACKEND.md §9): WAL-G base backups and continuous WAL archiving on this machine,
 * `backup_runs`, Telegram alerts (B-36a, docs/adr/0009-backups-local.md); the age-encrypted
 * offsite copy and its restore (B-36b, docs/adr/0013-backups-offsite.md); the daily check
 * `backup_verify` (verify.ts) and retention 7/4/12 (retention.ts) are B-36b part 2; the nightly
 * encrypted copy of the file storage (files-offsite.ts) is part 3; the restore rehearsal is B-37.
 */
export { AGE_IDENTITY, AGE_RECIPIENT, encryptedSize, identityLine, keyFileText, plainSize } from "./age";
export { alertText, notifyOwner, type AlertResult, type BackupAlert } from "./alerts";
export {
  AGE_RECIPIENT_VAR,
  BackupConfigError,
  localDay,
  OFFSITE_VARS,
  readOffsiteSettings,
  readOffsiteState,
  REGION_VAR,
  type OffsiteSettings,
  type OffsiteState,
} from "./config";
export {
  AGE_SUFFIX,
  checkRestoredBackups,
  offsiteKey,
  offsiteSystems,
  planOffsiteCopy,
  restoreFromOffsite,
  RESTORE_ROOT,
  runOffsiteCopy,
  type OffsiteCopyOptions,
  type OffsiteCopyResult,
  type OffsitePlan,
  type OffsiteRestoreOptions,
  type OffsiteRestoreResult,
  type RestoredCheck,
} from "./offsite";
export { MemoryOffsiteStore, S3OffsiteStore, type OffsiteStore } from "./offsite-store";
export {
  archiveFolder,
  archiveUntil,
  ERASED_FOLDER,
  erasedFolders,
  erasedHere,
  foldersOfErasure,
  ERASURES,
  inFolders,
  isPracticeCopy,
  keepErasureList,
  readErasureList,
  saveErasure,
  thisPanel,
  type ErasedFolders,
  type ErasureList,
  type ErasurePanel,
  type SavedErasure,
} from "./erasure-list";
export {
  archiveCopier,
  contentTypeOf,
  filesOffsiteKey,
  offsiteFileBuckets,
  OFFSITE_FILES,
  planFilesCopy,
  restoreFilesFromOffsite,
  runFilesCopy,
  storageBucket,
  type ArchiveCopier,
  type FilesCopyOptions,
  type FilesCopyPlan,
  type FilesCopyResult,
  type FilesRestoreOptions,
  type FilesRestoreResult,
} from "./files-offsite";
export {
  backupsInFiles,
  isoWeek,
  planRetention,
  RETENTION,
  selectKept,
  type KeptBackups,
  type RetentionBackup,
  type RetentionCounts,
  type RetentionPlan,
} from "./retention-plan";
export {
  runBackupRetention,
  type RetentionOptions,
  type RetentionResult,
  type StoreOutcome,
} from "./retention";
export { backupForRestore, businessRows, parseRestoreTime } from "./restore";
export {
  compareRestore,
  isFirstSunday,
  KEY_TABLES,
  parseSnapshot,
  restoreFreeBytesNeeded,
  runRestoreTest,
  SNAPSHOT_SQL,
  type RestoreCheck,
  type RestoreCheckName,
  type RestoreTestOptions,
  type RestoreTestResult,
} from "./restore-test";
export {
  DockerComposeDriver,
  failureReason,
  localBackupDriver,
  recoveryTargetTime,
  type DockerComposeDriverOptions,
} from "./docker-driver";
export { AgentShell, type CommandShell, type ShellProcess } from "./agent-shell";
export {
  checkBackupOverdue,
  checkWalArchiving,
  runBaseBackup,
  type BaseBackupOptions,
  type BaseBackupResult,
  type OverdueCheckOptions,
  type WalCheckOptions,
  type WalCheckResult,
} from "./service";
export {
  filesOfBackup,
  freshCheck,
  MAX_BACKUP_AGE_MS,
  MIN_SIZE_RATIO,
  missingOffsite,
  runBackupVerify,
  sizeCheck,
  type VerifyCheck,
  type VerifyCheckName,
  type VerifyOptions,
  type VerifyResult,
} from "./verify";
export { ARCHIVE_TIMEOUT_MS, evaluateWal, readArchiverStatus, WAL_LAG_LIMIT_MS, type WalHealth } from "./wal";
export {
  BASE_BACKUP_FOLDER,
  BASE_BACKUP_NAME,
  backupWalRange,
  isBackupFilePath,
  manifestChecksum,
  parseBackupList,
  WAL_FOLDER,
  WAL_SEGMENT,
  walSegmentAt,
  walSegmentOfPath,
} from "./walg";
export type * from "./types";
