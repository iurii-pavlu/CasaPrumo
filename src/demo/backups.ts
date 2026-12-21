/**
 * Backup runs behind the Reports backup cards (S-21) and, later, Settings →
 * Резервные копии (A-27). Shaped like `backup_runs` in docs/BACKEND.md §9:
 * `id, kind, started_at, finished_at, status, size_bytes, location, checksum, error`.
 * Invented demo data; no provider is chosen yet, so locations stay generic.
 */
import { deepFreeze } from "./freeze";

/** `offsite`: a copy sent offsite (only the database has these rows, B-36b). */
export type BackupKind = "full" | "wal" | "files" | "verify" | "restore_test" | "offsite";
export type BackupStatus = "ok" | "failed" | "running";
/** `primary` = next to the VPS; `offsite` = a different provider (3-2-1). */
export type BackupLocation = "primary" | "offsite";

export interface BackupRun {
  id: string;
  kind: BackupKind;
  /** ISO instant with the São Paulo offset. */
  startedAt: string;
  finishedAt?: string;
  status: BackupStatus;
  sizeBytes?: number;
  location: BackupLocation;
  /** sha256 of the copy (`checksum` in §9); invented, shortened demo values. */
  checksum?: string;
  /** `true` when `backup_verify` matched the checksum; absent when not checked. */
  checksumOk?: boolean;
  /** Short error code, never a secret or a path with credentials. */
  error?: string;
}

/** Backup policy of docs/BACKEND.md §9 (A-27 makes it editable). */
export const backupPolicy = deepFreeze({
  /** Nightly full backup, America/Sao_Paulo. */
  fullAt: "03:00",
  /** No successful full backup by this time → alert. */
  alertIfMissingBy: "04:00",
  /** Continuous WAL archiving: the copy lags the database by at most this. */
  walMaxLagMinutes: 5,
  retention: { daily: 7, weekly: 4, monthly: 12 },
  /** Offsite copy at a different provider, encrypted on our side. */
  offsiteEncrypted: true,
  /** Monthly restore test into a scratch database. */
  restoreTest: "first-sunday",
} as const);

const MIB = 1024 * 1024;

export const backupRuns: readonly BackupRun[] = deepFreeze([
  // Sun 06/12
  {
    id: "br-0601-full",
    kind: "full",
    startedAt: "2026-12-06T03:00:00-03:00",
    finishedAt: "2026-12-06T03:04:00-03:00",
    status: "ok",
    sizeBytes: 141 * MIB,
    location: "primary",
    checksum: "sha256:3f9a0c7e…b41d",
    checksumOk: true,
  },
  {
    id: "br-0601-restore",
    kind: "restore_test",
    startedAt: "2026-12-06T03:30:00-03:00",
    finishedAt: "2026-12-06T03:52:00-03:00",
    status: "ok",
    location: "primary",
    checksumOk: true,
  },
  // Mon 07/12
  {
    id: "br-0701-full",
    kind: "full",
    startedAt: "2026-12-07T03:00:00-03:00",
    finishedAt: "2026-12-07T03:04:00-03:00",
    status: "ok",
    sizeBytes: 142 * MIB,
    location: "primary",
    checksum: "sha256:8be21d54…07a9",
    checksumOk: true,
  },
  {
    id: "br-0701-files",
    kind: "files",
    startedAt: "2026-12-07T03:10:00-03:00",
    finishedAt: "2026-12-07T03:13:00-03:00",
    status: "ok",
    location: "offsite",
  },
  {
    id: "br-0701-verify",
    kind: "verify",
    startedAt: "2026-12-07T03:20:00-03:00",
    finishedAt: "2026-12-07T03:21:00-03:00",
    status: "ok",
    location: "offsite",
    checksumOk: true,
  },
  // Last WAL segment shipped two minutes before the anchor clock (17:42).
  {
    id: "br-0701-wal",
    kind: "wal",
    startedAt: "2026-12-07T17:40:00-03:00",
    finishedAt: "2026-12-07T17:40:00-03:00",
    status: "ok",
    location: "offsite",
  },
]);
