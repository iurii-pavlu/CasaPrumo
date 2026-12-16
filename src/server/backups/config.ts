/**
 * Backup settings from the environment (B-36a, B-36b; docs/adr/0013-backups-offsite.md).
 *
 * The offsite copy (BACKEND.md §9) goes to an S3-compatible bucket at another provider than the
 * server (Backblaze B2 planned), every file encrypted with age to the owner's public key first.
 * All four BACKUP_S3_* variables and BACKUP_AGE_RECIPIENT set: the copy runs. All empty: backups
 * stay on this machine and the status says so. Anything in between is refused and names what is
 * missing, so a typo is found at once and never sends a file unencrypted or nowhere.
 */
import { AGE_IDENTITY, AGE_RECIPIENT } from "./age";

export const OFFSITE_VARS = [
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
] as const;
export const AGE_RECIPIENT_VAR = "BACKUP_AGE_RECIPIENT";
/** Optional: the bucket's region. Guessed from a Backblaze B2 endpoint, else `us-east-1`. */
export const REGION_VAR = "BACKUP_S3_REGION";

type Env = Record<string, string | undefined>;

export class BackupConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupConfigError";
  }
}

/** Everything the offsite copy needs. Holds the S3 secret: never log or store it. */
export interface OffsiteSettings {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** The owner's public age key; the private key is not on this machine. Empty only for a restore. */
  recipient: string;
  /** Host of the endpoint, for logs and `backup_runs.location` (no keys). */
  host: string;
}

export type OffsiteState =
  /** No offsite variables: backups stay on this machine only (normal on the PC). */
  | { state: "off" }
  /** Set up: every backup file is copied there, encrypted. Host and bucket only, never keys. */
  | { state: "on"; host: string; bucket: string };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Backblaze B2's S3 endpoints name their region: `s3.<region>.backblazeb2.com`. */
const B2_HOST = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/;

/**
 * Reads the offsite variables: null when none is set; throws `BackupConfigError` naming what is
 * wrong when only some are set, the endpoint is not https (plain http only to this machine, for
 * tests), or the age key is missing, is not an `age1…` public key, or is the private key. A
 * restore (`forRestore`) needs only the bucket: a new server may not have the public key yet.
 */
export function readOffsiteSettings(
  env: Env = process.env,
  { forRestore = false }: { forRestore?: boolean } = {},
): OffsiteSettings | null {
  const value = (name: string) => (env[name] ?? "").trim();
  const filled = OFFSITE_VARS.filter((name) => value(name) !== "");
  const recipient = value(AGE_RECIPIENT_VAR);
  if (filled.length === 0) {
    if (recipient !== "" && !forRestore)
      throw new BackupConfigError(
        `${AGE_RECIPIENT_VAR} is set but the BACKUP_S3_* variables are empty: fill in all four or empty ${AGE_RECIPIENT_VAR}`,
      );
    return null;
  }
  if (filled.length < OFFSITE_VARS.length) {
    const empty = OFFSITE_VARS.filter((name) => value(name) === "");
    throw new BackupConfigError(
      `Offsite backup is half set up: fill in ${empty.join(", ")} or empty all four`,
    );
  }
  let url: URL;
  try {
    url = new URL(value("BACKUP_S3_ENDPOINT"));
  } catch {
    throw new BackupConfigError("BACKUP_S3_ENDPOINT must be an https:// address");
  }
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !local)
    throw new BackupConfigError(
      "BACKUP_S3_ENDPOINT must be an https:// address (plain http only to this machine, for tests)",
    );
  if (recipient === "" && !forRestore)
    throw new BackupConfigError(`${AGE_RECIPIENT_VAR} is empty: offsite backups are sent only encrypted`);
  if (AGE_IDENTITY.test(recipient.toUpperCase()))
    throw new BackupConfigError(
      `${AGE_RECIPIENT_VAR} holds a PRIVATE age key. Put only the public key (age1…) on the server and keep the private key in your password manager`,
    );
  if (recipient !== "" && !AGE_RECIPIENT.test(recipient))
    throw new BackupConfigError(
      `${AGE_RECIPIENT_VAR} must be one age public key: age1 and 58 more characters, as age-keygen prints after "Public key:"`,
    );
  const region = value(REGION_VAR) || B2_HOST.exec(url.hostname)?.[1] || "us-east-1";
  return {
    endpoint: url.origin,
    region,
    bucket: value("BACKUP_S3_BUCKET"),
    accessKeyId: value("BACKUP_S3_ACCESS_KEY_ID"),
    secretAccessKey: value("BACKUP_S3_SECRET_ACCESS_KEY"),
    recipient,
    host: url.host,
  };
}

/** On or off, without secrets; throws like `readOffsiteSettings`. */
export function readOffsiteState(env: Env = process.env): OffsiteState {
  const settings = readOffsiteSettings(env);
  return settings ? { state: "on", host: settings.host, bucket: settings.bucket } : { state: "off" };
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
