/**
 * Backup settings from the environment (B-36a).
 *
 * The offsite copy (BACKUP_S3_*, BACKUP_AGE_RECIPIENT; docs/BACKEND.md §9) is built in B-36b,
 * with client-side encryption. Until then backups stay on this machine (the `backup-data`
 * Docker volume) even when the offsite variables are filled in: nothing leaves the machine
 * unencrypted. Half-filled variables are refused, so a typo is found now and not on the day
 * the offsite copy starts.
 */
export const OFFSITE_VARS = [
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
] as const;
export const AGE_RECIPIENT_VAR = "BACKUP_AGE_RECIPIENT";

type Env = Record<string, string | undefined>;

export class BackupConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupConfigError";
  }
}

export type OffsiteState =
  /** No offsite variables: local backups only (the PC; on the server until B-36b). */
  | { state: "off" }
  /** All set: B-36b will copy there, encrypted; until then nothing is sent. Host and bucket only, never keys. */
  | { state: "waiting_for_encryption"; host: string; bucket: string };

/** Reads the offsite variables; throws `BackupConfigError` naming the empty ones when only some are set. */
export function readOffsiteState(env: Env = process.env): OffsiteState {
  const value = (name: string) => (env[name] ?? "").trim();
  const filled = OFFSITE_VARS.filter((name) => value(name) !== "");
  if (filled.length === 0) return { state: "off" };
  if (filled.length < OFFSITE_VARS.length) {
    const empty = OFFSITE_VARS.filter((name) => value(name) === "");
    throw new BackupConfigError(
      `Offsite backup is half set up: fill in ${empty.join(", ")} or empty all four`,
    );
  }
  let host: string;
  try {
    const url = new URL(value("BACKUP_S3_ENDPOINT"));
    if (url.protocol !== "https:") throw new Error("not https");
    host = url.host;
  } catch {
    throw new BackupConfigError("BACKUP_S3_ENDPOINT must be an https:// address");
  }
  if (value(AGE_RECIPIENT_VAR) === "")
    throw new BackupConfigError(`${AGE_RECIPIENT_VAR} is empty: offsite backups are sent only encrypted`);
  return { state: "waiting_for_encryption", host, bucket: value("BACKUP_S3_BUCKET") };
}

/** The calendar day of `at` in `timeZone`, as `YYYY-MM-DD`. */
export function localDay(at: Date, timeZone: string): string {
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}
